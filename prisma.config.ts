import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx --conditions=react-server prisma/seed.ts",
  },
  datasource: {
    // Selalu DATABASE_URL. DIRECT_URL (endpoint Neon tanpa pooler) sengaja TIDAK dibaca di sini: hanya
    // scripts/vercel-build.mjs yang memakainya, dengan menukar DATABASE_URL khusus untuk `migrate deploy`.
    // Dengan begitu test, E2E, dan `migrate dev` lokal tidak pernah menyasar database production walau
    // DIRECT_URL kebetulan ada di .env. Tidak memakai env() agar `prisma generate` tidak gagal saat kosong.
    url: process.env.DATABASE_URL ?? "",
  },
});
