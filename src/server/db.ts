import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { env } from "@/server/env";

/**
 * Satu instance Prisma per proses. Di development, hot reload Next.js membuat
 * modul dievaluasi ulang; instance disimpan di globalThis agar koneksi tidak bocor.
 *
 * Aturan: query data milik user WAJIB lewat repository modul yang memfilter userId
 * (docs/02-database.md §4). Jangan memakai `db` langsung dari route/page.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function createClient() {
  return new PrismaClient({
    // Serverless + Neon: DATABASE_URL harus endpoint pooled (PgBouncer, host "-pooler"). Pool per instance
    // dibuat kecil karena tiap instance Vercel punya pool sendiri; koneksi menganggur dilepas cepat agar
    // compute Neon bisa tidur, dan timeout koneksi memberi ruang untuk cold start compute Neon.
    adapter: new PrismaPg({
      connectionString: env().DATABASE_URL,
      max: 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    }),
  });
}

export const db = globalForPrisma.prisma ?? createClient();

if (env().NODE_ENV !== "production") globalForPrisma.prisma = db;
