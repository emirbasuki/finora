import "server-only";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "@/server/env";

/**
 * Penyimpanan file lampiran. Implementasi saat ini: disk lokal (STORAGE_DIR).
 * Catatan deploy: di Vercel/serverless disk tidak permanen; ganti dengan object storage
 * (S3/R2) lewat interface yang sama di Tahap 10.
 */
export interface FileStorage {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

/** Key dibuat server: "<uuid user>/<uuid file>". Selain itu ditolak (mencegah path traversal). */
const KEY_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

function resolveKey(key: string): string {
  if (!KEY_RE.test(key)) throw new Error("storage key tidak valid");
  const root = path.resolve(env().STORAGE_DIR);
  const full = path.resolve(root, key);
  if (!full.startsWith(root + path.sep)) throw new Error("storage key di luar folder penyimpanan");
  return full;
}

export const localStorage: FileStorage = {
  async put(key, data) {
    const full = resolveKey(key);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, data, { flag: "wx" });
  },
  async get(key) {
    try {
      return new Uint8Array(await readFile(resolveKey(key)));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  },
  async delete(key) {
    await rm(resolveKey(key), { force: true });
  },
};

export const storage: FileStorage = localStorage;
