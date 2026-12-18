# Finora: Database (Tahap 2)

Sumber kebenaran struktur: [`prisma/schema.prisma`](../prisma/schema.prisma).
Alasan desain: [`01-arsitektur.md`](01-arsitektur.md) §1.3, §5, §6.
Dokumen ini menjelaskan aturan yang **tidak terlihat** dari schema saja: constraint SQL, invariant ledger, kebijakan hapus, dan pembagian tanggung jawab antara database dan service.

---

## 1. Menjalankan database lokal

| Perintah | Fungsi |
|---|---|
| `corepack pnpm db:up` | Menyalakan PostgreSQL 17 di Docker (port **5433**) |
| `corepack pnpm db:migrate` | Membuat/menerapkan migrasi (`prisma migrate dev`) |
| `corepack pnpm db:generate` | Generate Prisma Client ke `src/generated/prisma` |
| `corepack pnpm db:seed` | Mengisi data dev (idempoten, aman diulang) |
| `corepack pnpm db:studio` | Membuka Prisma Studio |

Koneksi diatur di `.env` (salin dari `.env.example`). Prisma 7 membaca URL dari `prisma.config.ts`, bukan dari `schema.prisma`.

**Aturan migrasi**
- Constraint yang tidak bisa ditulis di Prisma (CHECK, index ekspresi, trigger) ditambahkan **manual di file `migration.sql`**, di bawah SQL hasil generate.
- Setelah mengubah schema, cek drift: `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` harus menghasilkan migrasi kosong.
- Migrasi yang sudah diterapkan **tidak boleh diedit** (checksum). Perbaikan selalu lewat migrasi baru.

| Migrasi | Isi |
|---|---|
| `20261213075015_init` | Semua tabel, enum, index, CHECK dasar, index kategori `NULLS NOT DISTINCT` |
| `20261213075330_fix_investment_tx_check` | CHECK investasi memakai `COALESCE(…, FALSE)` (NULL sebelumnya lolos) |
| `20261213090000_ledger_integrity` | Composite FK, tautan pencairan utang, onDelete `Restrict`, trigger invariant ledger |
| `20261213120000_auth_rate_limits` | Tabel `auth_rate_limits` |
| `20261213160650_budget_category_fk_no_action` | `budget_categories.category_id` → `categories`: `Restrict` diganti `NoAction` |
| `20261213161500_budget_category_fk_deferred` | FK yang sama dibuat `DEFERRABLE INITIALLY DEFERRED` (lihat §5) |
| `20261214090000_fx_rates_per_user` | `fx_rates.user_id` (NOT NULL, FK `Cascade`); kurs global lama disalin ke tiap user lalu dihapus; unik `(user_id, base, quote, as_of_date)` |

---

## 2. Peta tabel

| Kelompok | Tabel |
|---|---|
| Identitas | `users`, `user_profiles`, `auth_sessions`, `auth_accounts`, `auth_verifications`, `auth_rate_limits`, `api_tokens` |
| Akun & kategori | `accounts`, `categories` |
| Ledger | `transactions`, `transaction_entries`, `transaction_attachments`, `attachment_blobs` (isi file bila `STORAGE_DRIVER=db`), `recurring_transactions`, `balance_checks` |
| Perencanaan | `budgets`, `budget_categories`, `savings_goals`, `savings_contributions` |
| Utang | `debts`, `debt_installments`, `debt_payments` |
| Investasi | `investments`, `investment_transactions`, `asset_prices`, `fx_rates` |
| Sistem | `notifications`, `net_worth_snapshots`, `audit_logs` |

ERD ada di `01-arsitektur.md` §5.

**Nilai yang sengaja tidak disimpan** (selalu dihitung, agar tidak pernah tidak sinkron):

| Nilai | Dihitung dari |
|---|---|
| Saldo akun | `SUM(transaction_entries.amount)` |
| Terkumpul di savings goal | `SUM(savings_contributions.amount)` |
| Sisa utang | `debts.principal − SUM(debt_payments.principal_amount)` |
| Status cicilan (lunas/terlambat) | pembayaran untuk cicilan itu vs `amount`, dan `due_date` |
| Posisi investasi (qty, harga rata-rata, realized P/L) | replay `investment_transactions` |

Pengecualian yang disengaja: `balance_checks.computed_balance` dan `difference` (bukti audit saat pengecekan), serta `net_worth_snapshots` (riwayat).

---

## 3. Invariant ledger (dijaga database)

Trigger `transaction_entries_ledger_trg` dan `transactions_ledger_trg` adalah **constraint trigger `DEFERRABLE INITIALLY DEFERRED`**. Pengecekannya terjadi saat `COMMIT`, sehingga header dan entry boleh ditulis dalam beberapa statement di dalam satu transaksi DB.

| `transactions.type` | Aturan |
|---|---|
| Semua | Minimal 1 entry |
| `INCOME`, `EXPENSE` | Tepat 1 entry; kategori wajib dan `kind` kategori sama dengan type |
| `TRANSFER` | Tepat 2 entry, akun berbeda, mata uang sama, `SUM(amount) = 0`, tanpa kategori |
| `ADJUSTMENT`, `INVESTMENT`, `DEBT` | Tepat 1 entry, tanpa kategori |

Konsekuensi untuk service (Tahap 5):
- Selalu tulis header + entry di dalam `prisma.$transaction`. Penulisan di luar transaksi akan ditolak saat commit.
- Pesan error trigger diawali `ledger:` dengan `ERRCODE check_violation`. Error ini dipetakan menjadi `AppError` 422.
- Mengubah `kind` kategori yang sudah dipakai tidak dicek ulang oleh trigger, jadi service harus menolaknya.

**Konsistensi header ↔ entry.** `transaction_entries` menyimpan salinan `user_id` dan `transaction_date` (untuk query saldo cepat). Composite FK `(transaction_id, user_id, transaction_date) → transactions` dengan `ON UPDATE CASCADE` menjamin keduanya selalu sama dengan header. Mengubah tanggal header otomatis ikut mengubah tanggal entry.

---

## 4. Isolasi data antar user

| Relasi | Dijaga oleh |
|---|---|
| entry → transaksi, akun, kategori | **DB**: composite FK dengan `user_id` |
| `balance_checks` → akun | **DB**: composite FK |
| `investments` → akun (sekaligus **mata uang harus sama**) | **DB**: composite FK `(account_id, user_id, currency)` |
| `investment_transactions` → investasi | **DB**: composite FK |
| `transactions.parent_id`, `recurring_id` | Service |
| `recurring_transactions` → akun, kategori | Service |
| `balance_checks.adjustment_transaction_id` | Service |
| `budget_categories.category_id` | Service |
| `savings_goals.linked_account_id`, `savings_contributions` → goal, transaksi | Service |
| `debts.account_id`, `disbursement_transaction_id` | Service |
| `debt_payments` → utang, cicilan (harus milik utang yang sama), transaksi | Service |
| `investment_transactions.transaction_id` | Service |

`debt_installments` dan `budget_categories` tidak punya `user_id`. Kepemilikannya selalu lewat join ke induk (`debts`, `budgets`), dan repository wajib melakukan join itu.

Aturan repository: **setiap query memfilter `user_id`**. Semua relasi berlabel "Service" wajib masuk test isolasi di Tahap 4–5.

---

## 5. Kebijakan hapus

| Kebijakan | Di mana | Alasan |
|---|---|---|
| **Arsip** (`archived_at`) | `accounts`, `categories`, `budgets`, `debts`, `investments` | Data yang punya riwayat tidak dihapus |
| **Soft delete** (`deleted_at`) | `transactions` | Riwayat tetap bisa diaudit dan dipulihkan |
| `Restrict` | akun/kategori dipakai entry; investasi yang punya transaksi; utang yang punya pembayaran; transaksi ledger yang ditunjuk `debt_payments`, `investment_transactions`, `balance_checks`, `debts.disbursement_transaction_id` | Riwayat tidak boleh hilang diam-diam; urutan hapus dipaksa lewat service |
| `NoAction` + `DEFERRABLE INITIALLY DEFERRED` | kategori dipakai budget (`budget_categories.category_id`) | Menghapus kategori yang dipakai budget tetap ditolak, tetapi pengecekan ditunda sampai COMMIT. Dengan `Restrict` (dicek seketika di tiap statement cascade) menghapus user gagal bila Postgres menghapus `categories` lebih dulu daripada `budgets`. Sifat `DEFERRABLE` tidak bisa ditulis di Prisma, jadi ada di `migration.sql`; `schema.prisma` memakai `onDelete: NoAction` |
| `Cascade` | dari `users` ke semua data miliknya; header → entry/lampiran; transaksi induk → anak (biaya transfer/bunga) | Satu kesatuan data |
| `SetNull` | `transactions.recurring_id`, `savings_contributions.transaction_id`, `debts.account_id`, `savings_goals.linked_account_id`, `debt_payments.installment_id` | Tautan opsional; record tetap valid tanpanya |

Hapus user (cascade dari `users`) diuji dengan data budget, tujuan tabungan, utang berpembayaran (pencairan + bunga), dan piutang (`tests/integration/user-delete-fk.test.ts`). FK `Restrict` pada `debts`/`debt_payments` ke `transactions`/`debts` tidak menghalangi cascade karena urutan eksekusi cascade Postgres menghapus `debt_payments` dan `debts` lebih dulu. Bila urutan itu ikut berubah di versi mendatang, perlakukan seperti `budget_categories` (jadikan `DEFERRABLE INITIALLY DEFERRED`).

**Soft delete berantai (wajib di service, satu `$transaction`):** saat transaksi di-soft-delete, service juga harus:
1. Soft delete transaksi anaknya (`parent_id`: biaya transfer, bunga).
2. Menghapus atau menandai record domain yang menunjuknya (`debt_payments`, `investment_transactions`, `savings_contributions`). Perhitungan utang/investasi/goal mengabaikan record yang transaksi ledger-nya sudah dihapus.
3. Menandai `balance_checks` akun terkait dengan `checked_date ≥ transaction_date` sebagai `STALE`.
4. Menulis `audit_logs`.

Saldo dan semua laporan selalu memfilter `transactions.deleted_at IS NULL`.

---

## 6. Daftar CHECK constraint

| Tabel | Aturan |
|---|---|
| `user_profiles` | mata uang ISO 3 huruf; dana darurat 1–60 bulan; ambang budget 1–100% |
| `accounts` | mata uang ISO; `is_liability` ⇔ type `CREDIT_CARD`/`PAYLATER`; liabilitas tidak boleh `is_liquid` |
| `categories` | nama unik per user per level (case-insensitive, `NULLS NOT DISTINCT`); bukan induk dirinya sendiri |
| `transactions` | bukan induk dirinya sendiri |
| `transaction_entries` | `amount ≠ 0` |
| `transaction_attachments` | `size_bytes > 0` |
| `recurring_transactions` | amount > 0; interval ≥ 1; type hanya INCOME/EXPENSE/TRANSFER; TRANSFER ⇔ ada `to_account_id` dan tanpa kategori; akun tujuan ≠ asal; `end_date ≥ start_date` |
| `balance_checks` | `difference = actual − computed`; `ADJUSTED` wajib punya transaksi penyesuaian |
| `budgets` | amount > 0; ambang 1–100; `CUSTOM` wajib `end_date`; `end_date ≥ start_date` |
| `budget_categories` | limit (jika ada) > 0 |
| `savings_goals` / `savings_contributions` | target > 0 / amount ≠ 0 |
| `debts` | pokok > 0; bunga ≥ 0; `due_date ≥ start_date` |
| `debt_installments` | amount > 0; sequence ≥ 1 |
| `debt_payments` | pokok ≥ 0, bunga ≥ 0, total > 0 |
| `investment_transactions` | fee, tax ≥ 0; kolom wajib per type (BUY/SELL: qty > 0, price, gross; DIVIDEND/INTEREST: gross > 0; FEE: fee > 0; SPLIT: ratio > 0) |
| `asset_prices` / `fx_rates` | harga ≥ 0 / kurs > 0, base ≠ quote |
| `net_worth_snapshots` | `net_worth = total_assets − total_liabilities` |

Catatan NULL: di PostgreSQL, CHECK yang hasilnya NULL dianggap **lolos**. Karena itu ekspresi bersyarat dibungkus `COALESCE(…, FALSE)`.

---

## 7. Aturan pencatatan per kejadian

Tabel lengkapnya ada di `01-arsitektur.md` §5.2. Tambahan dari revisi Tahap 2:

- **Pencairan utang/piutang:** transaksi `DEBT` dihubungkan lewat `debts.disbursement_transaction_id`. Kolom ini boleh kosong untuk utang lama yang dicatat tanpa arus kas.
- **Bayar bunga saja** (`principal_amount = 0`): tidak ada transaksi `DEBT` (entry 0 ditolak). `debt_payments.transaction_id` langsung menunjuk transaksi `EXPENSE` berkategori `INTEREST_EXPENSE` (piutang: `INCOME` berkategori `INTEREST_INCOME`).
- **Pembayaran utang/piutang** (Tahap 7): transaksi akar berkunci `debtpay:<paymentId>` (`DEBT` bila ada pokok, atau `EXPENSE`/`INCOME` bunga bila bunga saja); bunga di samping pokok adalah transaksi anak (`parent_id`). Transaksi itu, pencairan (`disbursement_transaction_id`), dan anaknya tidak bisa diubah/dihapus/dipulihkan lewat modul transaksi (409); kelola lewat modul utang. Aturan lengkap: [06-perencanaan.md](06-perencanaan.md).
- **Prefix `idempotencyKey` yang dicadangkan sistem** (ditolak bila dikirim klien): `opening:` (saldo awal akun), `seed:` (data seed), `debtpay:` (pembayaran utang), `recurring:`, `goal:<contributionId>` (transfer kontribusi tujuan tabungan), `invest:<investmentTxId>` (ledger transaksi investasi; tidak bisa diubah/dihapus/dipulihkan lewat modul transaksi).
- **Unique `recurring_transactions` ↔ transaksi:** `(recurring_id, transaction_date)` mencakup transaksi yang sudah di-soft-delete, sehingga transaksi hasil generate yang dihapus pengguna tidak dibuat ulang oleh job. Biaya (anak) tidak diberi `recurring_id`.
- **Investasi beda mata uang:** aset USD wajib dipegang di akun USD (dijaga composite FK). Konversi ke IDR hanya terjadi di pelaporan lewat `fx_rates`, yang **milik tiap user** (kurs manual satu user tidak memengaruhi user lain).
- **Investasi (Tahap 8):** BUY/SELL = transaksi `INVESTMENT` (tepat 1 entry di akun aset, tanpa kategori); `DIVIDEND` = transaksi `INCOME` kategori `DIVIDEND`, dan `investment_transactions.transaction_id` menunjuk transaksi INCOME itu. BUY tanpa arus kas dan SPLIT tidak punya transaksi ledger. Penghapusan user men-cascade aset, transaksi investasi, harga, dan kurs. Aturan: [07-investasi.md](07-investasi.md).
- **Kategori sistem** (`categories.system_key`): `BANK_FEE`, `INTEREST_EXPENSE`, `OTHER_EXPENSE`, `DIVIDEND`, `INTEREST_INCOME`, `OTHER_INCOME`. Tidak ada kategori "Investasi" maupun "Hasil Investasi", karena pembelian aset bukan pengeluaran dan laba jual masuk realized P/L (bukan pemasukan).

---

## 8. Seed data dev

`prisma/seed.ts` (idempoten):
- User `dev@finora.local` + profil. Password login diambil dari `SEED_USER_PASSWORD` di `.env` (akun `credential` Better Auth); kosong = user tanpa password.
- Profil + 30 kategori bawaan lewat `initializeUserData()` (`src/server/modules/users/initialize-user.ts`), fungsi yang sama dipakai saat registrasi.
- 8 akun: BCA, Mandiri, Tabungan Darurat, GoPay, OVO, Dompet, RDN Saham, Kartu Kredit BCA. Dibuat lewat `createAccount`; saldo awal dicatat sebagai transaksi `ADJUSTMENT`.
- Kurs USD/IDR manual (per user).
- Investasi (`prisma/seed-investments.ts`, Tahap 8): transfer BCA → RDN Saham, BBCA (beli 2 lot, beli 3 lot, jual 1 lot, dividen), TLKM dengan split 1:5, reksa dana unit pecahan, dan harga akhir bulan; tanggal relatif terhadap hari ini, idempoten.

- Riwayat ±6 bulan (`prisma/seed-history.ts`): gaji, sewa, tagihan, belanja harian, top up e-wallet dengan biaya, bayar kartu kredit, refund. Dibuat lewat `createTransaction` (aturan ledger sama dengan aplikasi). Deterministik dan idempoten lewat `idempotencyKey` `seed:v2:<tanggal>:<slot>`; mengubah pola → naikkan versi, versi lama dihapus otomatis.
- Perencanaan (`prisma/seed-planning.ts`, Tahap 7): budget bulanan "Kebutuhan bulanan" (Makan di Luar, Kopi & Jajan, Belanja Dapur dengan limit) dan mingguan "Jajan"; tujuan "Liburan" (satu setoran dengan transfer BCA → Tabungan Darurat, satu hanya pencatatan); utang "KTA Bank ABC" (pencairan ke BCA, FLAT 12× bunga 12%, 2 cicilan pertama dibayar); piutang "Teman (Budi)" tanpa jadwal; transaksi berulang "Iuran BPJS" dan "Asuransi jiwa" (mulai di kejadian berikut, tanpa backfill). Dibuat lewat service; idempoten (dicari menurut nama/deskripsi, sub-data hanya dibuat bila entitasnya masih kosong).
- Seed dijalankan dengan `tsx --conditions=react-server` karena service memakai paket `server-only`.

---

## 9. Catatan untuk tahap berikutnya

- **Autentikasi (Tahap 4, selesai):** lihat [03-autentikasi.md](03-autentikasi.md). Better Auth memakai `generateId: "uuid"`, model `authSession`/`authAccount`/`authVerification`/`authRateLimit`.
- **Test integrasi (Tahap 3):** uji SQL sementara ada di `prisma/sql-checks/` (jalankan: `docker exec -i finora-db psql -U finora -d finora < prisma/sql-checks/02-ledger-isolation.sql`). Pindahkan ke Vitest pada database test terpisah.
- **Index opsional bila nanti lambat:** `INCLUDE (amount)` pada index saldo; `created_at` sebagai pemecah urutan di daftar transaksi.
