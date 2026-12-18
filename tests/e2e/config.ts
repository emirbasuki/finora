import { tmpdir } from "node:os";
import { join } from "node:path";

/** Port server E2E; sengaja bukan 3000 (dipakai `pnpm dev`). */
export const E2E_PORT = 3100;
export const E2E_DB_NAME = "finora_e2e";

/**
 * URL server database untuk membuat/menghapus database E2E (terhubung ke database `postgres`).
 * Default = Postgres Docker lokal dari docker-compose.yml (kredensial dev publik di repo).
 * Di CI diisi lewat E2E_ADMIN_DATABASE_URL.
 */
export const adminDatabaseUrl = () =>
  process.env.E2E_ADMIN_DATABASE_URL ?? "postgresql://finora:finora_dev_password@localhost:5433/postgres";

export function e2eDatabaseUrl(): string {
  const url = new URL(adminDatabaseUrl());
  url.pathname = `/${E2E_DB_NAME}`;
  return url.toString();
}

export const e2eStorageDir = () => join(tmpdir(), "finora-e2e-uploads");

/** Satu user untuk seluruh run, supaya tidak terkena rate limit login. */
export const E2E_USER = {
  name: "Penguji E2E",
  email: "e2e@finora-e2e.local",
  password: "kata-sandi-e2e-aman-123",
};

export const AUTH_FILE = "tests/e2e/.auth/user.json";
