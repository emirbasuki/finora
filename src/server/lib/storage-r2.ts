import "server-only";
import { AwsClient } from "aws4fetch";
import { assertValidKey, type FileStorage } from "@/server/lib/storage-types";

export type R2Config = {
  accountId?: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Override endpoint S3 (default: https://<accountId>.r2.cloudflarestorage.com). */
  endpoint?: string;
};

const TIMEOUT_MS = 15_000;

/**
 * Penyimpanan lampiran di Cloudflare R2 (API kompatibel S3, ditandatangani SigV4 oleh aws4fetch).
 * Pesan error hanya memuat status HTTP dan key; tidak pernah URL, kredensial, atau isi respons.
 */
export function createR2Storage(cfg: R2Config, deps: { fetch?: typeof fetch } = {}): FileStorage {
  const doFetch = deps.fetch ?? fetch;
  const base = (cfg.endpoint ?? `https://${cfg.accountId}.r2.cloudflarestorage.com`).replace(/\/+$/, "");
  const client = new AwsClient({
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    service: "s3",
    region: "auto",
  });

  async function send(method: "PUT" | "GET" | "DELETE", key: string, init: { body?: Uint8Array; headers?: Record<string, string> } = {}) {
    const url = `${base}/${cfg.bucket}/${key}`;
    const signed = await client.sign(url, {
      method,
      headers: init.headers,
      body: init.body as BodyInit | undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return doFetch(signed);
  }

  return {
    async put(key, data) {
      assertValidKey(key);
      // If-None-Match: * = jangan menimpa objek yang sudah ada. Bila R2 ternyata tidak mendukung header ini,
      // aman dibuang karena key memuat UUID acak sehingga praktis tidak pernah bertabrakan.
      const res = await send("PUT", key, {
        body: data,
        headers: { "content-type": "application/octet-stream", "if-none-match": "*" },
      });
      if (res.status === 412) throw new Error(`R2 put gagal: objek sudah ada (key ${key})`);
      if (!res.ok) throw new Error(`R2 put gagal: status ${res.status} (key ${key})`);
    },
    async get(key) {
      assertValidKey(key);
      const res = await send("GET", key);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`R2 get gagal: status ${res.status} (key ${key})`);
      return new Uint8Array(await res.arrayBuffer());
    },
    async delete(key) {
      assertValidKey(key);
      const res = await send("DELETE", key);
      if (res.status === 404 || res.ok) return;
      throw new Error(`R2 delete gagal: status ${res.status} (key ${key})`);
    },
  };
}
