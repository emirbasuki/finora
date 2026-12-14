import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "@/server/db";
import { AppError, Errors } from "@/server/lib/errors";
import { logger } from "@/server/lib/logger";
import { storage } from "@/server/lib/storage";
import { writeAudit } from "@/server/modules/audit/audit";

export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_TRANSACTION = 5;

export type AttachmentView = {
  id: string;
  transactionId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: Date;
};

const select = { id: true, transactionId: true, fileName: true, mimeType: true, sizeBytes: true, createdAt: true } as const;

/**
 * Jenis file ditentukan dari isi (magic bytes), bukan dari nama/Content-Type kiriman klien,
 * agar file HTML/SVG tidak bisa menyamar sebagai gambar.
 */
export function sniffMimeType(bytes: Uint8Array): string | null {
  const b = bytes;
  const ascii = (start: number, len: number) => String.fromCharCode(...b.slice(start, start + len));
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && ascii(1, 3) === "PNG" && b[0] === 0x89) return "image/png";
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "image/webp";
  if (b.length >= 5 && ascii(0, 5) === "%PDF-") return "application/pdf";
  if (b.length >= 12 && ascii(4, 4) === "ftyp" && ["heic", "heix", "mif1", "msf1", "hevc"].includes(ascii(8, 4))) {
    return "image/heic";
  }
  return null;
}

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "image/heic": "heic",
};

/** Nama file aman untuk disimpan & ditampilkan; ekstensi mengikuti jenis asli. */
export function sanitizeFileName(name: string, mimeType: string): string {
  const base = name
    .replace(/\.[^.]*$/, "")
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N} ._()-]/gu, "_")
    .trim()
    .slice(0, 100);
  return `${base || "lampiran"}.${EXTENSIONS[mimeType] ?? "bin"}`;
}

async function requireOwnTransaction(userId: string, transactionId: string) {
  const t = await db.transaction.findFirst({ where: { id: transactionId, userId }, select: { id: true } });
  if (!t) throw Errors.notFound("Transaksi");
}

export async function listAttachments(userId: string, transactionId: string): Promise<AttachmentView[]> {
  await requireOwnTransaction(userId, transactionId);
  return db.transactionAttachment.findMany({ where: { userId, transactionId }, select, orderBy: { createdAt: "asc" } });
}

export async function addAttachment(
  userId: string,
  transactionId: string,
  file: { name: string; bytes: Uint8Array },
): Promise<AttachmentView> {
  if (file.bytes.byteLength === 0) throw Errors.validation("File kosong.");
  if (file.bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new AppError("PAYLOAD_TOO_LARGE", "Ukuran lampiran maksimal 4 MB.");
  }
  const mimeType = sniffMimeType(file.bytes);
  if (!mimeType) throw Errors.validation("Jenis file tidak didukung. Gunakan JPG, PNG, WEBP, HEIC, atau PDF.");

  await requireOwnTransaction(userId, transactionId);
  const tooMany = (count: number) =>
    count >= MAX_ATTACHMENTS_PER_TRANSACTION
      ? Errors.conflict(`Maksimal ${MAX_ATTACHMENTS_PER_TRANSACTION} lampiran per transaksi.`)
      : null;
  // Cek awal agar file tidak ditulis sia-sia; cek final ada di dalam transaksi DB (dengan kunci).
  const early = tooMany(await db.transactionAttachment.count({ where: { userId, transactionId } }));
  if (early) throw early;

  const storageKey = `${userId}/${randomUUID()}`;
  await storage.put(storageKey, file.bytes);
  try {
    return await db.$transaction(async (tx) => {
      // Kunci baris transaksi: unggahan paralel tidak bisa sama-sama lolos batas jumlah lampiran.
      await tx.$queryRaw`SELECT 1 FROM transactions WHERE id = ${transactionId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
      const late = tooMany(await tx.transactionAttachment.count({ where: { userId, transactionId } }));
      if (late) throw late;
      const created = await tx.transactionAttachment.create({
        data: {
          userId,
          transactionId,
          storageKey,
          fileName: sanitizeFileName(file.name, mimeType),
          mimeType,
          sizeBytes: file.bytes.byteLength,
        },
        select,
      });
      await writeAudit(tx, {
        userId,
        entityType: "transaction_attachment",
        entityId: created.id,
        action: "CREATE",
        after: { transactionId, fileName: created.fileName, mimeType, sizeBytes: created.sizeBytes },
      });
      return created;
    });
  } catch (err) {
    await storage.delete(storageKey).catch(() => undefined);
    throw err;
  }
}

export async function readAttachment(userId: string, attachmentId: string) {
  const row = await db.transactionAttachment.findFirst({
    where: { id: attachmentId, userId },
    select: { ...select, storageKey: true },
  });
  if (!row) throw Errors.notFound("Lampiran");
  const bytes = await storage.get(row.storageKey);
  if (!bytes) {
    logger.error({ attachmentId, userId }, "file lampiran hilang dari storage");
    throw Errors.notFound("File lampiran");
  }
  return { attachment: row, bytes };
}

export async function deleteAttachment(userId: string, attachmentId: string): Promise<void> {
  const row = await db.$transaction(async (tx) => {
    const found = await tx.transactionAttachment.findFirst({ where: { id: attachmentId, userId } });
    if (!found) throw Errors.notFound("Lampiran");
    await tx.transactionAttachment.delete({ where: { id: attachmentId } });
    await writeAudit(tx, {
      userId,
      entityType: "transaction_attachment",
      entityId: attachmentId,
      action: "DELETE",
      before: { transactionId: found.transactionId, fileName: found.fileName },
    });
    return found;
  });
  // File dihapus setelah commit: bila gagal, yang tersisa hanya file yatim (bukan record tanpa file).
  await storage.delete(row.storageKey).catch((err) => logger.warn({ err, attachmentId }, "gagal menghapus file lampiran"));
}
