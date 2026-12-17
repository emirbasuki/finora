import "server-only";
import { assertValidKey, type FileStorage } from "@/server/lib/storage-types";

/**
 * Driver lampiran di database (tabel attachment_blobs), dipakai bila STORAGE_DRIVER=db: deploy tanpa object
 * storage. Isi file ikut backup database. Batas ukuran tetap ditegakkan service lampiran (4 MB).
 * Prisma diimpor saat dipakai agar memilih driver lain tidak memuat klien database.
 */
async function client() {
  return (await import("@/server/db")).db;
}

/** "<user_id>/<uuid>" → user_id (sudah divalidasi assertValidKey). */
function ownerOf(key: string): string {
  return key.slice(0, key.indexOf("/"));
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

export const dbStorage: FileStorage = {
  async put(key, data) {
    assertValidKey(key);
    const db = await client();
    try {
      await db.attachmentBlob.create({ data: { storageKey: key, userId: ownerOf(key), data: new Uint8Array(data) } });
    } catch (err) {
      // Setara flag "wx" driver disk: key yang sama tidak pernah ditimpa.
      if (isUniqueViolation(err)) throw new Error(`storage key sudah ada: ${key}`);
      throw err;
    }
  },
  async get(key) {
    assertValidKey(key);
    const db = await client();
    const row = await db.attachmentBlob.findUnique({ where: { storageKey: key }, select: { data: true } });
    return row ? new Uint8Array(row.data) : null;
  },
  async delete(key) {
    assertValidKey(key);
    const db = await client();
    await db.attachmentBlob.deleteMany({ where: { storageKey: key } });
  },
};
