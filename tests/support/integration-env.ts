import { testDatabaseUrl } from "./test-db-url";

// Dijalankan sebelum setiap file test integrasi, sebelum modul aplikasi diimpor.
process.env.DATABASE_URL = testDatabaseUrl();
process.env.LOG_LEVEL = "silent";
