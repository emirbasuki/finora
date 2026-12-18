import "server-only";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "@/server/env";
import { dbStorage } from "@/server/lib/storage-db";
import { createR2Storage } from "@/server/lib/storage-r2";
import { assertValidKey, type FileStorage } from "@/server/lib/storage-types";

/**
 * Penyimpanan file lampiran. Driver dipilih lewat STORAGE_DRIVER:
 * - local: disk (STORAGE_DIR), default untuk dev dan test;
 * - db: tabel attachment_blobs di Postgres (production Vercel tanpa object storage; ikut backup database);
 * - r2: Cloudflare R2 (opsional).
 * Di Vercel wajib db atau r2 karena disk serverless tidak permanen.
 */
export { assertValidKey, KEY_RE, type FileStorage } from "@/server/lib/storage-types";

function resolveKey(key: string): string {
  assertValidKey(key);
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

let driver: FileStorage | undefined;

/** Driver dipilih saat panggilan pertama (bukan saat import) agar env divalidasi lazy seperti modul lain. */
function activeDriver(): FileStorage {
  if (!driver) {
    const e = env();
    driver =
      e.STORAGE_DRIVER === "db"
        ? dbStorage
        : e.STORAGE_DRIVER === "r2"
        ? createR2Storage({
            accountId: e.R2_ACCOUNT_ID,
            accessKeyId: e.R2_ACCESS_KEY_ID!,
            secretAccessKey: e.R2_SECRET_ACCESS_KEY!,
            bucket: e.R2_BUCKET!,
            endpoint: e.R2_ENDPOINT,
          })
        : localStorage;
  }
  return driver;
}

export const storage: FileStorage = {
  put: (key, data) => activeDriver().put(key, data),
  get: (key) => activeDriver().get(key),
  delete: (key) => activeDriver().delete(key),
};
