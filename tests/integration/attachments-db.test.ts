import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Driver lampiran di database (STORAGE_DRIVER=db), seperti production di Vercel tanpa object storage.
// Diset sebelum modul aplikasi diimpor (setup integration-env.ts memaksa "local").
vi.hoisted(() => {
  process.env.STORAGE_DRIVER = "db";
});

import * as attachmentItem from "@/app/api/v1/attachments/[id]/route";
import * as txAttachments from "@/app/api/v1/transactions/[id]/attachments/route";
import { env } from "@/server/env";
import { dbStorage } from "@/server/lib/storage-db";
import { MAX_ATTACHMENT_BYTES } from "@/server/modules/attachments/attachments.service";
import { createAccount, deleteAccount, type TestAccount } from "../support/auth-helpers";
import { JPEG, call, callUpload, catId, db, mkAccount, mkTx } from "../support/finance";

const users: string[] = [];
let A: TestAccount;
let B: TestAccount;

async function newTx(owner: TestAccount) {
  const acc = await mkAccount(owner.userId, `Acc-${randomUUID().slice(0, 6)}`);
  const cat = await catId(owner.userId, "Belanja");
  const r = await mkTx(owner.userId, { type: "EXPENSE", accountId: acc.id, categoryId: cat, amount: "1000", date: "2026-02-01" });
  return r.transaction.id;
}
const upload = (id: string, file: { name: string; bytes: Uint8Array; type?: string }, as: TestAccount = A) =>
  callUpload(txAttachments.POST, `/api/v1/transactions/${id}/attachments`, { cookie: as.cookie, id }, file);
const download = async (id: string, as: TestAccount = A) =>
  attachmentItem.GET(new NextRequest(`http://localhost:3000/api/v1/attachments/${id}`, { headers: { cookie: as.cookie } }), {
    params: Promise.resolve({ id }),
  });

beforeAll(async () => {
  A = await createAccount("attdba");
  B = await createAccount("attdbb");
  users.push(A.userId, B.userId);
});

afterAll(async () => {
  for (const id of users) await deleteAccount(id);
  await db.$disconnect();
});

describe("lampiran dengan STORAGE_DRIVER=db", () => {
  it("env memakai driver db", () => {
    expect(env().STORAGE_DRIVER).toBe("db");
  });

  it("unggah menyimpan isi file di attachment_blobs (bukan disk), unduh mengembalikan byte yang sama", async () => {
    const t = await newTx(A);
    const bytes = JPEG(2048);
    const r = await upload(t, { name: "struk.jpg", bytes });
    expect(r.status).toBe(201);

    const row = await db.transactionAttachment.findUniqueOrThrow({ where: { id: r.data.id } });
    const blob = await db.attachmentBlob.findUniqueOrThrow({ where: { storageKey: row.storageKey } });
    expect(blob.userId).toBe(A.userId);
    expect(Array.from(new Uint8Array(blob.data))).toEqual(Array.from(bytes));
    expect(existsSync(path.resolve(env().STORAGE_DIR, row.storageKey))).toBe(false);

    const res = await download(r.data.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual(Array.from(bytes));
  });

  it("batas ukuran tetap berlaku: tepat 4 MB diterima dan tersimpan utuh", async () => {
    const t = await newTx(A);
    const exact = JPEG(MAX_ATTACHMENT_BYTES);
    const r = await upload(t, { name: "pas.jpg", bytes: exact });
    expect(r.status).toBe(201);
    const row = await db.transactionAttachment.findUniqueOrThrow({ where: { id: r.data.id } });
    const blob = await db.attachmentBlob.findUniqueOrThrow({ where: { storageKey: row.storageKey } });
    expect(blob.data.byteLength).toBe(MAX_ATTACHMENT_BYTES);
  });

  it("user lain tidak bisa mengunduh lampiran (404)", async () => {
    const t = await newTx(A);
    const r = await upload(t, { name: "rahasia.jpg", bytes: JPEG() });
    expect((await download(r.data.id, B)).status).toBe(404);
  });

  it("hapus lampiran menghapus isi file di database", async () => {
    const t = await newTx(A);
    const r = await upload(t, { name: "hapus.jpg", bytes: JPEG() });
    const { storageKey } = await db.transactionAttachment.findUniqueOrThrow({ where: { id: r.data.id } });
    const del = await call(attachmentItem.DELETE, "", { cookie: A.cookie, method: "DELETE", id: r.data.id });
    expect(del.status).toBeLessThan(300);
    expect(await db.attachmentBlob.findUnique({ where: { storageKey } })).toBeNull();
  });
});

describe("dbStorage", () => {
  const keyOf = (userId: string) => `${userId}/${randomUUID()}`;

  it("put dua kali dengan key sama ditolak, isi lama tidak tertimpa", async () => {
    const key = keyOf(A.userId);
    await dbStorage.put(key, new Uint8Array([1, 2, 3]));
    await expect(dbStorage.put(key, new Uint8Array([9]))).rejects.toThrow(/sudah ada/);
    expect(Array.from((await dbStorage.get(key))!)).toEqual([1, 2, 3]);
    await dbStorage.delete(key);
    expect(await dbStorage.get(key)).toBeNull();
  });

  it("get/delete key yang tidak ada: null dan tanpa error", async () => {
    const key = keyOf(A.userId);
    expect(await dbStorage.get(key)).toBeNull();
    await expect(dbStorage.delete(key)).resolves.toBeUndefined();
  });

  it("key tidak valid ditolak sebelum menyentuh database", async () => {
    await expect(dbStorage.put("../etc/passwd", new Uint8Array([1]))).rejects.toThrow(/tidak valid/);
    await expect(dbStorage.get("bukan-key")).rejects.toThrow(/tidak valid/);
  });

  it("key milik user yang tidak ada ditolak FK", async () => {
    await expect(dbStorage.put(keyOf(randomUUID()), new Uint8Array([1]))).rejects.toThrow();
  });

  it("menghapus user ikut menghapus isi lampirannya", async () => {
    const C = await createAccount("attdbc");
    const key = keyOf(C.userId);
    await dbStorage.put(key, new Uint8Array([7]));
    await deleteAccount(C.userId);
    expect(await db.attachmentBlob.findUnique({ where: { storageKey: key } })).toBeNull();
  });
});
