import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDatabaseUrl } from "./test-db-url";

// Dijalankan sebelum setiap file test integrasi, sebelum modul aplikasi diimpor.
process.env.DATABASE_URL = testDatabaseUrl();
process.env.LOG_LEVEL = "silent";
process.env.BETTER_AUTH_SECRET = "integration-test-secret-integration-test-secret";
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.ALLOW_REGISTRATION = "true";

// Folder lampiran khusus test (dibersihkan oleh test lampiran). Harus diset sebelum env() pertama dipanggil.
process.env.STORAGE_DIR = join(tmpdir(), "finora-test-uploads");
// Selalu disk lokal: test tidak boleh menulis ke bucket R2 walau .env lokal berisi STORAGE_DRIVER=r2.
process.env.STORAGE_DRIVER = "local";
