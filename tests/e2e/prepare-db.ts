import { execSync } from "node:child_process";
import { rmSync } from "node:fs";
import pg from "pg";
import { adminDatabaseUrl, E2E_DB_NAME, e2eDatabaseUrl, e2eStorageDir } from "./config";

/** Membuat ulang database E2E dari nol, menerapkan migrasi, dan mengosongkan folder lampiran. */
async function main() {
  if (!/^[a-z0-9_]+$/.test(E2E_DB_NAME) || !E2E_DB_NAME.includes("e2e")) {
    throw new Error(`Nama database E2E harus mengandung "e2e": ${E2E_DB_NAME}`);
  }
  const client = new pg.Client({ connectionString: adminDatabaseUrl() });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS "${E2E_DB_NAME}" WITH (FORCE)`);
    await client.query(`CREATE DATABASE "${E2E_DB_NAME}"`);
  } finally {
    await client.end();
  }

  // --no-install: pakai bin lokal, jangan pernah mengunduh paket.
  execSync("npx --no-install prisma migrate deploy", {
    stdio: "pipe",
    env: { ...process.env, DATABASE_URL: e2eDatabaseUrl() },
  });
  rmSync(e2eStorageDir(), { recursive: true, force: true });
  console.log(`[e2e] database ${E2E_DB_NAME} siap`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
