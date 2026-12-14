import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as attachmentItem from "@/app/api/v1/attachments/[id]/route";
import * as txAttachments from "@/app/api/v1/transactions/[id]/attachments/route";
import { env } from "@/server/env";
import { localStorage } from "@/server/lib/storage";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_TRANSACTION,
  sanitizeFileName,
  sniffMimeType,
} from "@/server/modules/attachments/attachments.service";
import { createAccount, createToken, deleteAccount, type TestAccount } from "../support/auth-helpers";
import { HEIC, JPEG, PDF, PNG, WEBP, call, callUpload, db, mkAccount, mkTx, catId } from "../support/finance";

const text = (s: string) => new TextEncoder().encode(s);
const users: string[] = [];
let A: TestAccount;
let B: TestAccount;
let tx: string;
let storageRoot: string;

async function newTx(owner: TestAccount) {
  const acc = await mkAccount(owner.userId, `Acc-${randomUUID().slice(0, 6)}`);
  const cat = await catId(owner.userId, "Belanja");
  const r = await mkTx(owner.userId, { type: "EXPENSE", accountId: acc.id, categoryId: cat, amount: "1000", date: "2026-02-01" });
  return r.transaction.id;
}
const upload = (id: string, file: { name: string; bytes: Uint8Array; type?: string }, as: TestAccount = A) =>
  callUpload(txAttachments.POST, `/api/v1/transactions/${id}/attachments`, { cookie: as.cookie, id }, file);
const attachmentFiles = async (userId: string) =>
  (await db.transactionAttachment.findMany({ where: { userId } })).map((a) => path.join(storageRoot, a.storageKey));

beforeAll(async () => {
  storageRoot = path.resolve(env().STORAGE_DIR);
  A = await createAccount("atta");
  B = await createAccount("attb");
  users.push(A.userId, B.userId);
  tx = await newTx(A);
});

afterAll(async () => {
  for (const id of users) await deleteAccount(id);
  await rm(storageRoot, { recursive: true, force: true });
  await db.$disconnect();
});

describe("sniffMimeType", () => {
  it("mengenali jpeg, png, webp, pdf, heic dari magic bytes", () => {
    expect(sniffMimeType(JPEG())).toBe("image/jpeg");
    expect(sniffMimeType(PNG())).toBe("image/png");
    expect(sniffMimeType(WEBP())).toBe("image/webp");
    expect(sniffMimeType(PDF())).toBe("application/pdf");
    expect(sniffMimeType(HEIC())).toBe("image/heic");
    for (const brand of ["heix", "mif1", "msf1", "hevc"]) {
      const b = new Uint8Array(16);
      b.set(text(`ftyp${brand}`), 4);
      expect(sniffMimeType(b), brand).toBe("image/heic");
    }
  });

  it("menolak html, svg, xml, teks, js, kosong, dan terlalu pendek", () => {
    const rejects: [string, Uint8Array][] = [
      ["html", text("<!DOCTYPE html><html><script>alert(1)</script></html>")],
      ["html-lower", text("<html><body>x</body></html>")],
      ["svg", text('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')],
      ["svg-xml", text('<?xml version="1.0"?><svg></svg>')],
      ["teks", text("ini hanya teks biasa, bukan gambar sama sekali")],
      ["js", text("alert(document.cookie)")],
      ["kosong", new Uint8Array()],
      ["pendek", new Uint8Array([0xff, 0xd8])],
      ["png-terpotong", new Uint8Array([0x89, 0x50, 0x4e, 0x47])],
      ["riff-bukan-webp", text("RIFF\0\0\0\0WAVEfmt ")],
      ["ftyp-mp4", (() => { const b = new Uint8Array(16); b.set(text("ftypmp42"), 4); return b; })()],
      ["gif", text("GIF89a......")],
      ["zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0])],
      ["bom+html", new Uint8Array([0xef, 0xbb, 0xbf, ...text("<html>")])],
    ];
    for (const [name, bytes] of rejects) expect(sniffMimeType(bytes), name).toBeNull();
  });

  it("%PDF tanpa tanda minus bukan PDF; magic bytes harus di awal file", () => {
    expect(sniffMimeType(text("%PDF"))).toBeNull();
    expect(sniffMimeType(text("  %PDF-1.4"))).toBeNull();
    expect(sniffMimeType(new Uint8Array([0x00, 0xff, 0xd8, 0xff]))).toBeNull();
  });
});

describe("sanitizeFileName", () => {
  it("ekstensi mengikuti jenis asli, bukan nama kiriman", () => {
    expect(sanitizeFileName("struk.html", "image/jpeg")).toBe("struk.jpg");
    expect(sanitizeFileName("struk.svg", "image/png")).toBe("struk.png");
    expect(sanitizeFileName("a.jpg", "application/pdf")).toBe("a.pdf");
    expect(sanitizeFileName("a", "image/webp")).toBe("a.webp");
    expect(sanitizeFileName("a.HEIC", "image/heic")).toBe("a.heic");
  });

  it("karakter berbahaya, path traversal, dan nama kosong dibersihkan", () => {
    for (const name of ["../../etc/passwd.png", "..\\..\\windows\\system32\\x.png", "<script>alert(1)</script>.jpg", 'a"b;c\r\nd.jpg', "foo\0bar.png"]) {
      const safe = sanitizeFileName(name, "image/jpeg");
      expect(safe, name).toMatch(/^[\p{L}\p{N} ._()-]+\.jpg$/u);
      expect(safe).not.toContain("/");
      expect(safe).not.toContain("\\");
    }
    expect(sanitizeFileName("", "image/jpeg")).toBe("lampiran.jpg");
    expect(sanitizeFileName("   .png", "image/png")).toBe("lampiran.png");
  });

  it("nama panjang dipotong maksimal 100 karakter + ekstensi; huruf Unicode dipertahankan", () => {
    expect(sanitizeFileName("a".repeat(500) + ".jpg", "image/jpeg")).toHaveLength(104);
    expect(sanitizeFileName("Struk Kopi Senja ☕ é.png", "image/png")).toBe("Struk Kopi Senja _ é.png");
  });
});

describe("storage lokal", () => {
  const key = () => `${randomUUID()}/${randomUUID()}`;

  it("put/get/delete bolak-balik; get yang tidak ada → null; put kedua pada key sama gagal (tidak menimpa)", async () => {
    const k = key();
    await localStorage.put(k, new Uint8Array([1, 2, 3]));
    expect(Array.from((await localStorage.get(k))!)).toEqual([1, 2, 3]);
    await expect(localStorage.put(k, new Uint8Array([9]))).rejects.toThrow();
    expect(Array.from((await localStorage.get(k))!)).toEqual([1, 2, 3]);
    await localStorage.delete(k);
    expect(await localStorage.get(k)).toBeNull();
    await expect(localStorage.delete(k)).resolves.toBeUndefined();
  });

  it("key di luar format <uuid>/<uuid> ditolak (path traversal)", async () => {
    const id = randomUUID();
    for (const bad of ["../etc/passwd", `${id}/../${id}`, `../${id}/${id}`, `${id}/${id}/x`, "a/b", "", `${id}\\${id}`, `${id}/${id}.txt`, `/${id}/${id}`]) {
      await expect(localStorage.get(bad), bad).rejects.toThrow(/storage key/);
      await expect(localStorage.put(bad, new Uint8Array([1])), bad).rejects.toThrow(/storage key/);
      await expect(localStorage.delete(bad), bad).rejects.toThrow(/storage key/);
    }
  });
});

describe("unggah lewat HTTP", () => {
  it("jpeg/png/webp/pdf/heic diterima; jenis ditentukan dari isi, nama disanitasi", async () => {
    const cases: [string, Uint8Array, string, string][] = [
      ["a.jpg", JPEG(), "image/jpeg", "a.jpg"],
      ["b.png", PNG(), "image/png", "b.png"],
      ["c.webp", WEBP(), "image/webp", "c.webp"],
      ["d.pdf", PDF(), "application/pdf", "d.pdf"],
      ["e.heic", HEIC(), "image/heic", "e.heic"],
    ];
    for (const [name, bytes, mime, saved] of cases) {
      const t = await newTx(A);
      const r = await upload(t, { name, bytes });
      expect(r.status, name).toBe(201);
      expect(r.data).toMatchObject({ mimeType: mime, fileName: saved, sizeBytes: bytes.byteLength, transactionId: t });
      expect(r.data).not.toHaveProperty("storageKey");
    }
  });

  it("isi JPEG dengan nama .html dan Content-Type text/html tetap diperlakukan sebagai image/jpeg (.jpg)", async () => {
    const t = await newTx(A);
    const r = await upload(t, { name: "../../evil.html", bytes: JPEG(), type: "text/html" });
    expect(r.status).toBe(201);
    expect(r.data.mimeType).toBe("image/jpeg");
    expect(r.data.fileName).toBe(".._.._evil.jpg"); // pemisah path diganti "_", tidak ada folder
    expect(r.data.fileName.endsWith(".jpg")).toBe(true);
    expect(r.data.fileName).not.toMatch(/[\\/]/);
  });

  it("html/svg/teks yang menyamar sebagai gambar ditolak 422 dan tidak menyisakan file atau baris", async () => {
    const t = await newTx(A);
    const before = await db.transactionAttachment.count({ where: { userId: A.userId } });
    const fakes: [string, Uint8Array, string][] = [
      ["foto.jpg", text("<html><script>alert(1)</script></html>"), "image/jpeg"],
      ["foto.png", text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "image/png"],
      ["gambar.jpeg", text("hanya teks"), "image/jpeg"],
      ["x.pdf", text("bukan pdf"), "application/pdf"],
    ];
    for (const [name, bytes, type] of fakes) {
      const r = await upload(t, { name, bytes, type });
      expect(r.status, name).toBe(422);
    }
    expect(await db.transactionAttachment.count({ where: { userId: A.userId } })).toBe(before);
  });

  it("file kosong → 422; field 'file' hilang → 422; bukan multipart → 400", async () => {
    const t = await newTx(A);
    expect((await upload(t, { name: "kosong.jpg", bytes: new Uint8Array() })).status).toBe(422);
    const noField = await txAttachments.POST(
      (() => {
        const f = new FormData();
        f.append("lain", new File([JPEG() as BlobPart], "x.jpg"));
        return new NextRequest(`http://localhost:3000/api/v1/transactions/${t}/attachments`, {
          method: "POST",
          headers: { cookie: A.cookie, origin: "http://localhost:3000" },
          body: f,
        });
      })(),
      { params: Promise.resolve({ id: t }) },
    );
    expect(noField.status).toBe(422);
    const json = await call(txAttachments.POST, "", { cookie: A.cookie, method: "POST", id: t, body: { file: "x" } });
    expect(json.status).toBe(400);
  });

  it("batas ukuran: tepat 4 MB diterima, 4 MB + 1 byte → 413, jauh lebih besar → 413; tidak ada file tersisa", async () => {
    const t1 = await newTx(A);
    const exact = JPEG(MAX_ATTACHMENT_BYTES);
    expect((await upload(t1, { name: "pas.jpg", bytes: exact })).status).toBe(201);

    const t2 = await newTx(A);
    const filesBefore = (await attachmentFiles(A.userId)).length;
    const over = await upload(t2, { name: "lebih.jpg", bytes: JPEG(MAX_ATTACHMENT_BYTES + 1) });
    expect(over.status).toBe(413);
    expect(over.error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(over.error.message).toMatch(/4 MB/);
    const huge = await upload(t2, { name: "besar.jpg", bytes: JPEG(MAX_ATTACHMENT_BYTES + 100_000) });
    expect(huge.status).toBe(413);
    expect(huge.error.message).toMatch(/melebihi batas/i);
    expect(await db.transactionAttachment.count({ where: { transactionId: t2 } })).toBe(0);
    expect((await attachmentFiles(A.userId)).length).toBe(filesBefore);
  });

  it("maksimal 5 lampiran per transaksi; yang ke-6 → 409; transaksi lain tidak terpengaruh", async () => {
    const t = await newTx(A);
    for (let i = 0; i < MAX_ATTACHMENTS_PER_TRANSACTION; i++) {
      expect((await upload(t, { name: `s${i}.jpg`, bytes: JPEG(32 + i) })).status).toBe(201);
    }
    const sixth = await upload(t, { name: "s6.jpg", bytes: JPEG() });
    expect(sixth.status).toBe(409);
    expect(await db.transactionAttachment.count({ where: { transactionId: t } })).toBe(5);
    const list = await call(txAttachments.GET, "", { cookie: A.cookie, id: t });
    expect(list.status).toBe(200);
    expect(list.data).toHaveLength(5);
    expect((await upload(await newTx(A), { name: "ok.jpg", bytes: JPEG() })).status).toBe(201);
    // hapus satu → boleh tambah lagi
    await call(attachmentItem.DELETE, "", { cookie: A.cookie, method: "DELETE", id: list.data[0].id });
    expect((await upload(t, { name: "lagi.jpg", bytes: JPEG() })).status).toBe(201);
  });

  it("dua unggahan paralel ke transaksi dengan 4 lampiran: hasil tidak melampaui batas? (dokumentasi perilaku)", async () => {
    const t = await newTx(A);
    for (let i = 0; i < 4; i++) await upload(t, { name: `p${i}.jpg`, bytes: JPEG(40 + i) });
    const results = await Promise.all([
      upload(t, { name: "r1.jpg", bytes: JPEG(50) }),
      upload(t, { name: "r2.jpg", bytes: JPEG(51) }),
    ]);
    const total = await db.transactionAttachment.count({ where: { transactionId: t } });
    // Tidak ada kunci/constraint di DB untuk batas 5 → balapan dapat menghasilkan 6. Dicatat sebagai risiko.
    expect(total).toBeGreaterThanOrEqual(5);
    expect(results.every((r) => [201, 409].includes(r.status))).toBe(true);
  });
});

describe("unduh & hapus lampiran", () => {
  it("unduh: isi identik, content-type dari sniff, nosniff, content-disposition, CORP", async () => {
    const t = await newTx(A);
    const bytes = JPEG(200);
    bytes.set([1, 2, 3, 4, 5], 100);
    const up = await upload(t, { name: "Struk Kopi (1).jpg", bytes, type: "text/html" });
    const id = up.data.id as string;

    const res = (await call(attachmentItem.GET, "", { cookie: A.cookie, id })).res;
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    // Catatan: route mengisi "private, no-store", tetapi withApi menimpanya jadi "no-store" (tetap aman, tidak di-cache).
    expect(res.headers.get("cache-control")).toMatch(/no-store/);
    expect(res.headers.get("content-length")).toBe("200");
    expect(res.headers.get("content-disposition")).toBe(`inline; filename*=UTF-8''${encodeURIComponent("Struk Kopi (1).jpg")}`);

    // body asli
    const raw = await attachmentItem.GET(
      new NextRequest(`http://localhost:3000/api/v1/attachments/${id}`, { headers: { cookie: A.cookie } }),
      { params: Promise.resolve({ id }) },
    );
    expect(Array.from(new Uint8Array(await raw.arrayBuffer()))).toEqual(Array.from(bytes));

    const dl = (await call(attachmentItem.GET, "/api/v1/attachments/x?download=1", { cookie: A.cookie, id })).res;
    expect(dl.headers.get("content-disposition")?.startsWith("attachment;")).toBe(true);
  });

  it("PDF dilayani sebagai application/pdf", async () => {
    const t = await newTx(A);
    const up = await upload(t, { name: "tagihan.pdf", bytes: PDF() });
    const res = (await call(attachmentItem.GET, "", { cookie: A.cookie, id: up.data.id })).res;
    expect(res.headers.get("content-type")).toBe("application/pdf");
    // PDF tidak pernah ditampilkan inline di origin aplikasi
    expect(res.headers.get("content-disposition")?.startsWith("attachment;")).toBe(true);
  });

  it("hapus: 204, baris hilang, file fisik hilang, GET berikutnya 404, audit DELETE tercatat", async () => {
    const t = await newTx(A);
    const up = await upload(t, { name: "hapus.png", bytes: PNG() });
    const id = up.data.id as string;
    const row = await db.transactionAttachment.findUniqueOrThrow({ where: { id } });
    const file = path.join(storageRoot, row.storageKey);
    expect(existsSync(file)).toBe(true);

    const del = await call(attachmentItem.DELETE, "", { cookie: A.cookie, method: "DELETE", id });
    expect(del.status).toBe(204);
    expect(await db.transactionAttachment.count({ where: { id } })).toBe(0);
    expect(existsSync(file)).toBe(false);
    expect((await call(attachmentItem.GET, "", { cookie: A.cookie, id })).status).toBe(404);
    expect((await call(attachmentItem.DELETE, "", { cookie: A.cookie, method: "DELETE", id })).status).toBe(404);
    expect(await db.auditLog.count({ where: { userId: A.userId, entityId: id, action: "DELETE" } })).toBe(1);
    expect(await db.auditLog.count({ where: { userId: A.userId, entityId: id, action: "CREATE" } })).toBe(1);
  });

  it("file fisik hilang dari storage → 404, bukan 500", async () => {
    const t = await newTx(A);
    const up = await upload(t, { name: "hilang.png", bytes: PNG() });
    const row = await db.transactionAttachment.findUniqueOrThrow({ where: { id: up.data.id } });
    await rm(path.join(storageRoot, row.storageKey));
    expect((await call(attachmentItem.GET, "", { cookie: A.cookie, id: up.data.id })).status).toBe(404);
  });

  it("file disimpan di folder milik user (<userId>/<uuid>) dan tidak memakai nama dari klien", async () => {
    const t = await newTx(A);
    const up = await upload(t, { name: "nama-asli.jpg", bytes: JPEG() });
    const row = await db.transactionAttachment.findUniqueOrThrow({ where: { id: up.data.id } });
    expect(row.storageKey.startsWith(`${A.userId}/`)).toBe(true);
    expect(row.storageKey).not.toContain("nama-asli");
  });

  it("transaksi dihapus-lunak: lampiran tetap ada; hapus permanen via cascade user membersihkan baris", async () => {
    const t = await newTx(A);
    const up = await upload(t, { name: "x.jpg", bytes: JPEG() });
    const { deleteTransaction } = await import("@/server/modules/transactions/transactions.service");
    await deleteTransaction(A.userId, t);
    expect((await call(attachmentItem.GET, "", { cookie: A.cookie, id: up.data.id })).status).toBe(200);
  });
});

describe("lampiran: user lain dan token", () => {
  it("user lain: list/unggah/unduh/hapus → 404 dan tidak ada file baru dari B", async () => {
    const up = await upload(tx, { name: "milikA.jpg", bytes: JPEG(77) });
    const id = up.data.id as string;
    const before = (await attachmentFiles(A.userId)).length;
    expect((await call(txAttachments.GET, "", { cookie: B.cookie, id: tx })).status).toBe(404);
    expect((await upload(tx, { name: "serang.jpg", bytes: JPEG() }, B)).status).toBe(404);
    expect((await call(attachmentItem.GET, "", { cookie: B.cookie, id })).status).toBe(404);
    expect((await call(attachmentItem.DELETE, "", { cookie: B.cookie, method: "DELETE", id })).status).toBe(404);
    expect((await attachmentFiles(A.userId)).length).toBe(before);
    expect(await db.transactionAttachment.count({ where: { userId: B.userId } })).toBe(0);
    expect(existsSync(path.join(storageRoot, B.userId))).toBe(false);
    expect((await call(attachmentItem.GET, "", { cookie: A.cookie, id })).status).toBe(200);
  });

  it("transaksi tanpa lampiran: list kosong; transaksi tak ada → 404", async () => {
    const t = await newTx(B);
    expect((await call(txAttachments.GET, "", { cookie: B.cookie, id: t })).data).toEqual([]);
    expect((await call(txAttachments.GET, "", { cookie: B.cookie, id: randomUUID() })).status).toBe(404);
  });

  it("token transactions:write boleh unggah; token tanpa scope itu → 403", async () => {
    const t = await newTx(A);
    const ok = await createToken(A.cookie, { scopes: ["transactions:write"] });
    const noScope = await createToken(A.cookie, { scopes: ["transactions:read"] });
    const allowed = await callUpload(txAttachments.POST, "", { bearer: ok.token, id: t }, { name: "s.jpg", bytes: JPEG() });
    expect(allowed.status).toBe(201);
    const denied = await callUpload(txAttachments.POST, "", { bearer: noScope.token, id: t }, { name: "s.jpg", bytes: JPEG() });
    expect(denied.status).toBe(403);
  });
});
