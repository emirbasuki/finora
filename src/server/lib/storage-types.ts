/**
 * Tipe dan validasi key bersama untuk driver penyimpanan (disk lokal dan R2).
 * Modul terpisah agar storage.ts dan storage-r2.ts tidak saling mengimpor.
 */
export interface FileStorage {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

/** Key dibuat server: "<uuid user>/<uuid file>". Selain itu ditolak (mencegah path traversal). */
export const KEY_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

export function assertValidKey(key: string): void {
  if (!KEY_RE.test(key)) throw new Error("storage key tidak valid");
}
