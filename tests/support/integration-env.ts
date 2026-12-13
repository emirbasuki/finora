import { testDatabaseUrl } from "./test-db-url";

// Dijalankan sebelum setiap file test integrasi, sebelum modul aplikasi diimpor.
process.env.DATABASE_URL = testDatabaseUrl();
process.env.LOG_LEVEL = "silent";
process.env.BETTER_AUTH_SECRET = "integration-test-secret-integration-test-secret";
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.ALLOW_REGISTRATION = "true";
