// Build di Vercel: migrasi database hanya untuk deploy Production (bukan Preview), lalu next build.
// Migrasi WAJIB lewat DIRECT_URL (endpoint Neon tanpa "-pooler"): prisma migrate memakai advisory lock
// tingkat sesi yang tidak andal lewat pooler mode transaksi (build bisa macet atau lock tertinggal).
// DIRECT_URL hanya dipakai di sini, dengan menukar DATABASE_URL untuk perintah migrasi saja.
//
// Migrasi berjalan sebelum `next build`: bila build gagal, database sudah berskema baru sementara
// deployment lama tetap melayani. Karena itu migrasi harus kompatibel mundur (expand/contract), lihat docs/09.
import { execSync } from "node:child_process";

const run = (cmd, env = process.env) => execSync(cmd, { stdio: "inherit", env });

if (process.env.VERCEL_ENV === "production") {
  const direct = process.env.DIRECT_URL;
  if (!direct) {
    console.error("[vercel-build] DIRECT_URL belum diisi (scope Production). Isi dengan connection string Neon direct, lalu Redeploy.");
    process.exit(1);
  }
  let host = "";
  try {
    host = new URL(direct).hostname;
  } catch {
    console.error("[vercel-build] DIRECT_URL bukan URL yang valid.");
    process.exit(1);
  }
  if (host.includes("-pooler")) {
    console.error("[vercel-build] DIRECT_URL memakai host pooler. Pakai connection string Neon direct (tanpa \"-pooler\").");
    process.exit(1);
  }
  console.log("[vercel-build] Production: menjalankan prisma migrate deploy lewat DIRECT_URL");
  run("pnpm exec prisma migrate deploy", { ...process.env, DATABASE_URL: direct });
} else {
  console.log(`[vercel-build] VERCEL_ENV=${process.env.VERCEL_ENV ?? "(kosong)"}: migrasi dilewati`);
}
run("pnpm exec next build");
