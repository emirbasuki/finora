# Finora

Aplikasi manajemen keuangan pribadi: transaksi, multi-akun, budget, tujuan tabungan, utang, portofolio investasi, dan analitik.

Saldo **selalu dihitung dari ledger** (tidak pernah disimpan sebagai angka yang bisa diedit). Ada fitur **rekonsiliasi** untuk mencocokkan saldo dengan aplikasi bank/e-wallet, dan **quick capture** dari iPhone (Back Tap → Shortcut).

> Status: Tahap 10 dari 10 sedang berjalan (testing E2E, kesiapan deploy, backup terjadwal; menunggu deploy ke production). Tahap 1-9 selesai, termasuk analitik, insight, laporan Excel/PDF, dan Power Query. Lihat roadmap di [docs/01-arsitektur.md](docs/01-arsitektur.md#8-roadmap-implementasi).

## Stack

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS 4 · shadcn/ui · PostgreSQL 17 · Prisma 7 · Zod · Vitest

## Menjalankan secara lokal

Prasyarat: Node.js ≥ 22, Docker Desktop.

```bash
corepack enable            # sekali saja, mengaktifkan pnpm
cp .env.example .env       # isi BETTER_AUTH_SECRET & SEED_USER_PASSWORD
pnpm install
pnpm db:up                 # PostgreSQL di Docker (port 5433)
pnpm db:deploy             # terapkan migrasi
pnpm db:seed               # user dev + akun + riwayat 6 bulan + contoh budget/tujuan/utang/berulang/investasi
pnpm dev                   # http://localhost:3000
```

Login dengan `dev@finora.local` dan password dari `SEED_USER_PASSWORD`, atau daftar akun baru di `/register`.

Transaksi berulang dan notifikasi dijalankan oleh cron harian (`GET /api/cron/daily`, `vercel.json`) dan juga secara lazy saat halaman dibuka. Di production isi `CRON_SECRET` (≥ 32 karakter); lihat [docs/06-perencanaan.md](docs/06-perencanaan.md#pemicu-cron--lazy).

Jika `pnpm` tidak dikenali (corepack belum di-enable), awali perintah dengan `corepack`, mis. `corepack pnpm dev`.

## Perintah

| Perintah | Fungsi |
|---|---|
| `pnpm dev` | Server development |
| `pnpm build` / `pnpm start` | Build & jalankan production |
| `pnpm lint` | ESLint |
| `pnpm typecheck` | Pemeriksaan tipe TypeScript |
| `pnpm test` | Semua test (unit + integrasi database) |
| `pnpm e2e` | Test E2E Playwright (build production lokal di port 3100 dengan database `finora_e2e`; butuh Docker DB menyala) |
| `pnpm e2e:smoke` | Smoke test read-only; arahkan ke production dengan `E2E_BASE_URL` |
| `pnpm db:migrate` | Buat/terapkan migrasi saat schema berubah (sekaligus `prisma generate`) |
| `pnpm db:studio` | Prisma Studio |

Test integrasi memakai database terpisah `finora_test` yang dibuat otomatis, sehingga data dev tidak tersentuh.

Pertama kali menjalankan E2E: `pnpm exec playwright install chromium`. Bila browser unduhan diblokir, set `E2E_BROWSER_CHANNEL=chrome`.

## Deploy

Target production: Vercel (Hobby) + Neon (PostgreSQL 17, Singapura), lampiran struk disimpan di database, tanpa layanan berbayar. Backup `pg_dump` terenkripsi harian disimpan sebagai artifact GitHub Actions (30 hari) dan langsung diuji dengan dipulihkan ke Postgres sementara. CI (`.github/workflows/ci.yml`) menjalankan lint, typecheck, dan test di setiap push, serta E2E pada pull request ke `main`. Panduan lengkap untuk pemula: [docs/09-deploy.md](docs/09-deploy.md).

## Struktur

```
prisma/            schema, migrasi, seed
src/app/           halaman (App Router) dan REST API /api/v1
src/components/    ui (shadcn), layout, shared
src/lib/           util aman untuk klien: money.ts, dates.ts
src/server/        db, env, logger, error, api-handler, modul bisnis
tests/             test integrasi, util test, dan E2E (tests/e2e)
scripts/           build Vercel dan skrip backup/restore (scripts/backup)
docs/              arsitektur, desain database, panduan deploy
```

## Dokumentasi

- [Arsitektur, rumus keuangan, roadmap](docs/01-arsitektur.md)
- [Database: constraint, invariant ledger, kebijakan hapus](docs/02-database.md)
- [Autentikasi & token API (iOS Shortcut / Excel)](docs/03-autentikasi.md)
- [Quick capture dari iPhone (Shortcut + Back Tap)](docs/04-ios-shortcut.md)
- [Dashboard: metrik, rumus, dan API](docs/05-dashboard.md)
- [Perencanaan: budget, tujuan, utang/piutang, transaksi berulang, notifikasi, cron](docs/06-perencanaan.md)
- [Investasi: pencatatan, replay posisi, harga & kurs, ROI, API](docs/07-investasi.md)
- [Analitik, insight, dan laporan: rumus metrik, Excel/PDF, Power Query, API](docs/08-analitik.md)
- [Deploy ke internet: Vercel + Neon, backup, pemulihan, iPhone](docs/09-deploy.md)
