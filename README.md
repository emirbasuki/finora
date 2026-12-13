# Finora

Aplikasi manajemen keuangan pribadi: transaksi, multi-akun, budget, tujuan tabungan, utang, portofolio investasi, dan analitik.

Saldo **selalu dihitung dari ledger** (tidak pernah disimpan sebagai angka yang bisa diedit). Ada fitur **rekonsiliasi** untuk mencocokkan saldo dengan aplikasi bank/e-wallet, dan **quick capture** dari iPhone (Back Tap → Shortcut).

> Status: Tahap 6 dari 10 (dashboard). Lihat roadmap di [docs/01-arsitektur.md](docs/01-arsitektur.md#8-roadmap-implementasi).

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
pnpm db:seed               # user dev + akun + riwayat transaksi 6 bulan
pnpm dev                   # http://localhost:3000
```

Login dengan `dev@finora.local` dan password dari `SEED_USER_PASSWORD`, atau daftar akun baru di `/register`.

Jika `pnpm` tidak dikenali (corepack belum di-enable), awali perintah dengan `corepack`, mis. `corepack pnpm dev`.

## Perintah

| Perintah | Fungsi |
|---|---|
| `pnpm dev` | Server development |
| `pnpm build` / `pnpm start` | Build & jalankan production |
| `pnpm lint` | ESLint |
| `pnpm typecheck` | Pemeriksaan tipe TypeScript |
| `pnpm test` | Semua test (unit + integrasi database) |
| `pnpm db:migrate` | Buat/terapkan migrasi saat schema berubah (sekaligus `prisma generate`) |
| `pnpm db:studio` | Prisma Studio |

Test integrasi memakai database terpisah `finora_test` yang dibuat otomatis, sehingga data dev tidak tersentuh.

## Struktur

```
prisma/            schema, migrasi, seed
src/app/           halaman (App Router) dan REST API /api/v1
src/components/    ui (shadcn), layout, shared
src/lib/           util aman untuk klien: money.ts, dates.ts
src/server/        db, env, logger, error, api-handler, modul bisnis
tests/             test integrasi dan util test
docs/              arsitektur & desain database
```

## Dokumentasi

- [Arsitektur, rumus keuangan, roadmap](docs/01-arsitektur.md)
- [Database: constraint, invariant ledger, kebijakan hapus](docs/02-database.md)
- [Autentikasi & token API (iOS Shortcut / Excel)](docs/03-autentikasi.md)
- [Quick capture dari iPhone (Shortcut + Back Tap)](docs/04-ios-shortcut.md)
- [Dashboard: metrik, rumus, dan API](docs/05-dashboard.md)
