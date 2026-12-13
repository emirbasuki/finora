import "dotenv/config";

/**
 * URL database khusus test. Default: database `finora_test` di server yang sama
 * dengan DATABASE_URL. Test integrasi TIDAK PERNAH menyentuh database dev.
 */
export function testDatabaseUrl(): string {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error("DATABASE_URL atau TEST_DATABASE_URL harus diisi (lihat .env.example).");
  const url = new URL(base);
  url.pathname = "/finora_test";
  return url.toString();
}
