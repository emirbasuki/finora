# Finora: Analisis, Arsitektur & Desain Database (Tahap 1)

Status: **disetujui** (13 Des 2026). Revisi Tahap 2 tercatat di [`02-database.md`](02-database.md).
Tanggal: 13 Desember 2026

---

## 1. Analisis requirement

### 1.1 Masalah utama yang harus diselesaikan

Masalah nyata yang memicu proyek ini: **saldo di aplikasi finance tidak pernah cocok dengan saldo asli di bank dan e-wallet.** Karena itu Finora dibangun di atas tiga prinsip, dan semua modul lain mengikutinya:

1. **Saldo tidak pernah disimpan sebagai angka yang bisa diedit.** Saldo selalu dihitung dari riwayat transaksi (ledger). Kalau angka salah, pasti ada transaksi yang bisa ditunjuk.
2. **Rekonsiliasi adalah fitur inti, bukan tambahan.** Pengguna memasukkan saldo asli dari aplikasi bank, Finora menunjukkan selisihnya, dan selisih yang tidak ketemu dicatat sebagai *penyesuaian* yang terlihat (bukan disembunyikan).
3. **Mencatat harus secepat mungkin.** Endpoint *quick capture* untuk iOS Shortcut (dipicu Back Tap) supaya transaksi kecil tidak terlewat.

### 1.2 Tambahan di luar spesifikasi (diusulkan)

| Tambahan | Alasan |
|---|---|
| **Rekonsiliasi saldo** (`balance_checks`) | Menjawab masalah utama di atas. |
| **Quick capture API + token pribadi** | Back Tap iPhone → Shortcut → `POST /api/v1/quick/...`. |
| **Akun tipe kartu kredit / paylater** | Umum di Indonesia, dan ini *liabilitas*, bukan aset. |
| **Tipe transaksi `ADJUSTMENT`** | Saldo awal & koreksi rekonsiliasi tidak boleh terhitung sebagai pemasukan/pengeluaran. |
| **Biaya transfer** (mis. BI-FAST Rp2.500) | Transfer antarbank sering ada biaya admin; dicatat sebagai pengeluaran terpisah yang terhubung ke transfer. |
| **`fx_rates`** | Saham AS dan kripto berdenominasi USD, jadi net worth butuh kurs sejak fase investasi. |
| **`net_worth_snapshots`** | Riwayat net worth butuh nilai investasi di masa lalu; menyimpan snapshot harian jauh lebih andal daripada menghitung ulang. (Keputusan Tahap 9: riwayat tetap dihitung ulang dari ledger, tabel ini tidak dipakai; lihat [08-analitik.md](08-analitik.md#9-keputusan-tidak-memakai-snapshot).) |
| **`audit_logs` + soft delete** | Data historis harus bisa diaudit. |
| **Excel via Power Query** | Selain export .xlsx, Excel bisa menarik data langsung dari endpoint ber-token dan di-*refresh* (“connect ke Excel”). |

### 1.3 Penyesuaian dari spesifikasi (dengan alasan)

- **`transactions` dipecah menjadi `transactions` + `transaction_entries`.** Satu transaksi punya satu atau lebih *entry* (baris per akun). Pemasukan/pengeluaran = 1 entry, transfer = 2 entry yang jumlahnya nol. Ini membuat transfer atomik, saldo mudah dihitung, dan tidak ada kolom `to_account_id` yang setengah terisi.
- **Tabel `dividends` digabung ke `investment_transactions`** (tipe `DIVIDEND`). Satu sumber kebenaran untuk semua kejadian investasi, sesuai aturan “hindari duplikasi”.
- **`savings_goals.current_amount` tidak disimpan**, tetapi dihitung dari `savings_contributions`, supaya tidak bisa tidak sinkron.
- **Tabel autentikasi diberi prefiks `auth_`** supaya tidak bentrok dengan tabel `accounts` milik keuangan.

---

## 2. Tantangan teknis & solusinya

| # | Tantangan | Solusi |
|---|---|---|
| 1 | **Presisi uang** di JavaScript (float) | DB: `NUMERIC(20,4)`. Server: `Prisma.Decimal` (decimal.js). JSON API: angka dikirim sebagai **string**. Tidak ada `number` untuk uang di mana pun. Pembulatan hanya saat tampilan. |
| 2 | **Zona waktu** (batas hari/bulan) | `transaction_date` bertipe `DATE` (tanggal lokal Asia/Jakarta). Timestamp teknis `timestamptz` (UTC). Batas periode dihitung dengan helper tunggal `src/server/lib/dates.ts`. |
| 3 | **Transfer harus atomik** | Semua mutasi multi-baris dalam `prisma.$transaction`. Invariant dicek di service: entry transfer harus berjumlah 0. |
| 4 | **Konsistensi saldo vs performa** | Saldo = `SUM(entries)`, dengan index `(account_id, transaction_date)`. Untuk data pribadi ini cepat. Cache/materialized view hanya jika nanti terbukti lambat. |
| 5 | **Duplikasi transaksi** (Shortcut di-retry saat sinyal jelek) | `idempotency_key` unik per user. Plus peringatan “mungkin duplikat” (akun, nominal, tanggal sama ±1 hari). |
| 6 | **Mengedit transaksi lama** merusak rekonsiliasi | `balance_checks` setelah tanggal transaksi yang diedit ditandai `stale` dan ditampilkan untuk dicek ulang. |
| 7 | **Koreksi investasi** (edit buy lama) | Posisi (qty, avg cost, realized P/L) selalu dihitung ulang dengan *replay* seluruh `investment_transactions` secara kronologis. Tidak ada angka posisi yang disimpan. |
| 8 | **Isolasi data user** | Semua query lewat repository yang mewajibkan `userId`. Tidak ada `findUnique({ id })` tanpa `userId`. Diuji khusus. |
| 9 | **Multi-mata uang** | Setiap akun & investasi punya `currency`. Laporan dikonversi ke mata uang dasar user (IDR) dengan `fx_rates`. Fase awal hanya IDR + kurs manual. |
| 10 | **Hapus akun/kategori yang punya riwayat** | Tidak dihapus, tetapi **diarsipkan**. Hapus permanen hanya jika belum dipakai. |
| 11 | **Keamanan token Shortcut** | Token disimpan sebagai hash, punya *scope* (mis. hanya `transactions:write`), bisa dicabut, ada rate limit. |
| 12 | **App harus bisa diakses dari iPhone** | Back Tap butuh server yang terjangkau dari HP, jadi harus di-*deploy* online (atau via Tailscale). Lihat Pertanyaan terbuka. |

---

## 3. Arsitektur sistem

### 3.1 Gambaran besar

```
 Browser (Next.js UI)          iPhone Shortcut (Back Tap)      Excel (Power Query)
        │  session cookie              │  Bearer token              │  Bearer token (read)
        ▼                              ▼                            ▼
 ┌───────────────────────────────────────────────────────────────────────────┐
 │ Next.js (App Router) — satu aplikasi                                      │
 │                                                                           │
 │  app/(app)/*  Server Components ──┐        app/api/v1/*  Route Handlers   │
 │  (halaman, baca data)             │        (REST: validasi Zod, auth)     │
 │                                   ▼                 ▼                     │
 │                 ┌───────────────────────────────────────────┐             │
 │                 │ server/modules/*   SERVICE (logika bisnis)│             │
 │                 │   calculations.ts  (fungsi murni + test)  │             │
 │                 │   repository.ts    (Prisma, selalu userId)│             │
 │                 └───────────────────────────────────────────┘             │
 │  app/api/cron/*  (recurring, notifikasi budget/utang/insight)             │
 └───────────────────────────────────────┬───────────────────────────────────┘
                                         ▼
                         PostgreSQL (Prisma ORM)   +  Object storage (lampiran struk)
```

### 3.2 Keputusan arsitektur

| Keputusan | Pilihan | Alasan |
|---|---|---|
| Bentuk aplikasi | **Monolit modular Next.js** | Untuk 1 user, backend terpisah hanya menambah biaya deploy & kompleksitas. Batas modul dijaga di folder `server/modules`, sehingga bisa dipisah nanti. |
| API | **REST `/api/v1`** untuk semua mutasi | Dipakai bersama oleh UI, iOS Shortcut, dan Excel. Satu jalur validasi. |
| Pembacaan data halaman | Server Components memanggil service langsung | Tanpa round-trip HTTP, tetap lewat service yang sama. |
| State klien | TanStack Query | Cache, invalidasi setelah mutasi, loading/error state konsisten. |
| Auth | **Better Auth** (email + password, sesi di DB) | Hash password bawaan (scrypt), sesi DB yang bisa dicabut, rate limit, adapter Prisma. Token Shortcut/Excel memakai tabel `api_tokens` sendiri (scope bebas). Alternatif: Auth.js. |
| Validasi | Zod, skema dipakai bersama klien & server | Server selalu memvalidasi ulang. |
| Uang | `Prisma.Decimal` + helper `money.ts` | Lihat tantangan #1. |
| Logging | pino (JSON) | Terstruktur, ada `requestId`. Tanpa data sensitif di log. |
| Error | `AppError(code, status, details)` → respons `{ error: { code, message, details } }` | Konsisten untuk UI dan Shortcut. |
| Job terjadwal | Route `/api/cron/*` dilindungi `CRON_SECRET` | Jalan di Vercel Cron atau cron VPS; idempoten. |
| Lampiran | Interface `FileStorage` (`src/server/lib/storage.ts`): disk lokal saat dev (`STORAGE_DRIVER=local`), tabel `attachment_blobs` di Postgres saat prod (`STORAGE_DRIVER=db`, ikut backup database). Driver Cloudflare R2 (`STORAGE_DRIVER=r2`, API S3 via `aws4fetch`) tersedia sebagai opsi | Bisa diganti tanpa mengubah modul transaksi. Batas 4 MB per lampiran karena body fungsi Vercel maks 4,5 MB. |
| Harga pasar | Interface `PriceProvider` (v1: `ManualPriceProvider`) | API pasar bisa ditambahkan nanti tanpa mengubah perhitungan. |
| Insight | Interface `InsightRule` (v1: rule-based) | Mesin AI nanti cukup jadi implementasi lain. |
| Export | `exceljs` (.xlsx), `@react-pdf/renderer` (PDF) | |
| Test | Vitest (unit perhitungan + integrasi DB), Playwright (e2e) | Perhitungan keuangan ditulis sebagai fungsi murni agar mudah diuji. |
| Dev lokal | Docker Compose untuk PostgreSQL, pnpm via corepack | Docker & Node 24 sudah terpasang. |

---

## 4. Struktur folder

```
Finance/
├─ .claude/                      # agent planner / coder / tester / reviewer
├─ docs/                         # dokumen desain (file ini), API, relasi DB
├─ docker-compose.yml            # PostgreSQL lokal
├─ prisma/
│  ├─ schema.prisma
│  ├─ migrations/
│  └─ seed.ts                    # data dev realistis (akun, kategori, 6 bulan transaksi)
├─ src/
│  ├─ app/
│  │  ├─ (auth)/login, register
│  │  ├─ (app)/                  # layout terlindungi: sidebar + nav mobile
│  │  │  ├─ dashboard/
│  │  │  ├─ transactions/
│  │  │  ├─ accounts/[id]/
│  │  │  ├─ reconcile/
│  │  │  ├─ categories/  budgets/  goals/  debts/
│  │  │  ├─ investments/[id]/
│  │  │  ├─ analytics/  reports/  settings/
│  │  └─ api/
│  │     ├─ v1/<resource>/route.ts
│  │     ├─ v1/quick/            # endpoint ringkas untuk iOS Shortcut
│  │     └─ cron/
│  ├─ components/
│  │  ├─ ui/                     # shadcn/ui
│  │  ├─ charts/                 # wrapper Recharts
│  │  └─ shared/                 # MoneyText, DateRangePicker, EmptyState, ConfirmDialog
│  ├─ features/<modul>/          # komponen & hook UI per modul
│  ├─ server/
│  │  ├─ db.ts  auth.ts
│  │  ├─ modules/<modul>/
│  │  │  ├─ <modul>.schema.ts        # Zod
│  │  │  ├─ <modul>.repository.ts    # Prisma, wajib userId
│  │  │  ├─ <modul>.service.ts       # aturan bisnis, $transaction
│  │  │  ├─ <modul>.calculations.ts  # fungsi murni
│  │  │  └─ __tests__/
│  │  ├─ lib/ money.ts dates.ts errors.ts logger.ts idempotency.ts api-handler.ts
│  │  ├─ providers/ price/ storage/ fx/
│  │  ├─ insights/rules/
│  │  ├─ reports/
│  │  └─ jobs/
│  └─ lib/                       # util yang aman dipakai klien (format Rupiah, dll.)
└─ tests/e2e/
```

Modul server: `accounts`, `categories`, `transactions`, `reconciliation`, `recurring`, `budgets`, `goals`, `debts`, `investments`, `analytics`, `insights`, `reports`, `notifications`.

---

## 5. Desain database (ERD)

Konvensi: semua tabel `id UUID`, `created_at`, `updated_at`; tabel milik user punya `user_id` (FK, di-index). Uang `NUMERIC(20,4)`, kuantitas `NUMERIC(28,10)` (kripto), harga `NUMERIC(24,8)`, kurs `NUMERIC(24,10)`.

```mermaid
erDiagram
  users ||--|| user_profiles : has
  users ||--o{ api_tokens : has
  users ||--o{ accounts : owns
  users ||--o{ categories : owns
  categories ||--o{ categories : "parent (maks 2 level)"

  users ||--o{ transactions : owns
  transactions ||--|{ transaction_entries : "1..n baris"
  accounts ||--o{ transaction_entries : "mutasi"
  categories ||--o{ transaction_entries : "klasifikasi"
  transactions ||--o{ transaction_attachments : has
  transactions ||--o{ transactions : "biaya transfer (parent)"
  recurring_transactions ||--o{ transactions : generates
  accounts ||--o{ balance_checks : "rekonsiliasi"
  balance_checks |o--o| transactions : "penyesuaian"

  users ||--o{ budgets : owns
  budgets ||--|{ budget_categories : covers
  categories ||--o{ budget_categories : in

  users ||--o{ savings_goals : owns
  savings_goals ||--o{ savings_contributions : has
  savings_contributions |o--o| transactions : "opsional"

  accounts ||--o{ investments : "akun broker/wallet"
  investments ||--o{ investment_transactions : has
  investment_transactions |o--o| transactions : "arus kas"
  investments ||--o{ asset_prices : priced

  users ||--o{ debts : owns
  debts ||--o{ debt_installments : schedule
  debts ||--o{ debt_payments : has
  debt_payments |o--|| transactions : "arus kas"

  users ||--o{ notifications : receives
  users ||--o{ net_worth_snapshots : has
  users ||--o{ audit_logs : has
```

### 5.1 Tabel dan kolom kunci

**Identitas**
- `users`: email (unik), name, email_verified. Tabel sesi Better Auth: `auth_sessions`, `auth_accounts`, `auth_verifications`.
- `user_profiles`: user_id (unik), base_currency (`IDR`), timezone (`Asia/Jakarta`), locale (`id-ID`), emergency_fund_target_months.
- `api_tokens`: user_id, name (“iPhone Shortcut”), token_hash, scopes[], last_used_at, revoked_at.

**Akun & kategori**
- `accounts`: user_id, name, type (`BANK | CASH | EWALLET | SAVINGS | INVESTMENT | CREDIT_CARD | PAYLATER | OTHER`), currency, institution, is_liability (otomatis untuk kartu kredit/paylater), is_liquid (untuk dana darurat), include_in_net_worth, archived_at, sort_order.
  Unik: `(user_id, name)`.
- `categories`: user_id, parent_id, name, kind (`INCOME | EXPENSE`), icon, color, is_system, archived_at.
  Unik: `(user_id, parent_id, name)`.

**Transaksi**
- `transactions`: user_id, type (`INCOME | EXPENSE | TRANSFER | ADJUSTMENT | INVESTMENT | DEBT`), transaction_date (DATE), description, notes, source (`MANUAL | SHORTCUT | RECURRING | IMPORT`), parent_id (biaya transfer), recurring_id, idempotency_key, deleted_at.
  Unik: `(user_id, idempotency_key)`. Index: `(user_id, transaction_date)`, `(user_id, type, transaction_date)`.
- `transaction_entries`: transaction_id, user_id, account_id, category_id (null untuk transfer), amount (bertanda: + masuk ke akun, − keluar dari akun).
  Index: `(account_id, transaction_date)` (tanggal didenormalisasi dari induk), `(category_id)`.
  Constraint di service: `TRANSFER` = tepat 2 entry, akun berbeda, jumlah 0. `INCOME`/`EXPENSE` = 1 entry dengan kategori sesuai kind-nya.
- `transaction_attachments`: transaction_id, storage_key, file_name, mime_type, size_bytes.
- `recurring_transactions`: user_id, template (type, akun, kategori, amount, description), frequency (`DAILY | WEEKLY | MONTHLY | YEARLY`), interval, start_date, end_date, next_run_date, is_active. Hasil generate unik pada `(recurring_id, transaction_date)` supaya job aman dijalankan ulang.
- `balance_checks`: user_id, account_id, checked_date, actual_balance, computed_balance, difference, adjustment_transaction_id, status (`MATCHED | ADJUSTED | STALE`).

**Perencanaan**
- `budgets`: user_id, name, period_type (`WEEKLY | MONTHLY | CUSTOM`), start_date, end_date, amount, alert_threshold_pct (default 80), is_repeating.
- `budget_categories`: budget_id, category_id, amount (opsional: limit per kategori). Unik `(budget_id, category_id)`.
- `savings_goals`: user_id, name, target_amount, deadline, description, status (`ACTIVE | ACHIEVED | CANCELLED`), linked_account_id (opsional).
- `savings_contributions`: goal_id, user_id, amount (− untuk penarikan), contribution_date, transaction_id (opsional, jika memang ada perpindahan uang).
- `debts`: user_id, kind (`PAYABLE | RECEIVABLE`), counterparty, principal, interest_rate, start_date, due_date, account_id, status (`ACTIVE | PAID | WRITTEN_OFF`).
- `debt_installments`: debt_id, due_date, amount, status (`DUE | PAID | OVERDUE`).
- `debt_payments`: debt_id, installment_id (opsional), payment_date, principal_amount, interest_amount, transaction_id.

**Investasi**
- `investments`: user_id, account_id (akun broker/exchange), asset_class (`ID_STOCK | US_STOCK | ETF | MUTUAL_FUND | BOND | SUKUK | GOLD | CRYPTO | DEPOSIT | OTHER`), symbol, name, currency, unit (`SHARE | UNIT | GRAM | COIN | NOMINAL`), archived_at.
- `investment_transactions`: investment_id, user_id, type (`BUY | SELL | DIVIDEND | INTEREST | FEE | SPLIT`), trade_date, quantity, price, fee, tax, gross_amount, transaction_id (entry kas terkait).
- `asset_prices`: investment_id, price, currency, as_of_date, source (`MANUAL | API`). Unik `(investment_id, as_of_date)`.
- `fx_rates`: user_id, base_currency, quote_currency (= mata uang dasar user), rate, as_of_date, source. Unik `(user_id, base, quote, as_of_date)`. Kurs milik tiap user (Tahap 8).

**Sistem**
- `notifications`: user_id, type, title, body, data (jsonb), read_at.
- `net_worth_snapshots`: user_id, snapshot_date, total_assets, total_liabilities, net_worth, breakdown (jsonb). Unik `(user_id, snapshot_date)`.
- `audit_logs`: user_id, entity_type, entity_id, action (`CREATE | UPDATE | DELETE`), before (jsonb), after (jsonb), source.

### 5.2 Bagaimana setiap kejadian keuangan dicatat

| Kejadian | `transactions.type` | Entry | Masuk hitungan pemasukan/pengeluaran? |
|---|---|---|---|
| Gaji masuk BCA | INCOME | BCA +10.000.000 (kat. Gaji) | Pemasukan |
| Makan via GoPay | EXPENSE | GoPay −35.000 (kat. Makanan) | Pengeluaran |
| Refund belanja | EXPENSE | GoPay +50.000 (kat. Belanja) | Mengurangi pengeluaran |
| Top up GoPay dari BCA + biaya | TRANSFER + anak EXPENSE | BCA −100.000, GoPay +100.000; anak: BCA −1.000 (kat. Biaya Admin) | Hanya biaya Rp1.000 |
| Saldo awal akun | ADJUSTMENT | BCA +5.000.000 | Tidak |
| Selisih rekonsiliasi | ADJUSTMENT | GoPay −12.500 | Tidak (ditampilkan terpisah sebagai “selisih tak tercatat”) |
| Setor ke RDN broker | TRANSFER | BCA −5.000.000, RDN +5.000.000 | Tidak |
| Beli saham BBCA | INVESTMENT | RDN −(harga×qty + fee) | Tidak (alokasi aset) |
| Jual saham | INVESTMENT | RDN +(harga×qty − fee − pajak) | Tidak (laba/rugi masuk metrik investasi) |
| Dividen | INCOME | RDN +net (kat. Dividen) | Pemasukan |
| Pinjam uang dari teman | DEBT | Cash +1.000.000 | Tidak |
| Bayar cicilan pokok + bunga | DEBT + anak EXPENSE | BCA −pokok; anak: BCA −bunga (kat. Bunga) | Hanya bunga |
| Bayar tagihan kartu kredit | TRANSFER | BCA −X, Kartu Kredit +X | Tidak (pengeluarannya sudah tercatat saat belanja pakai kartu) |

---

## 6. Rumus perhitungan inti

Semua dihitung dari record DB, dalam mata uang dasar (IDR), mengabaikan transaksi yang `deleted_at` terisi. Periode `P` = rentang tanggal inklusif (Asia/Jakarta).

**Saldo & arus kas**
- `Saldo(akun, t) = Σ entries.amount` untuk akun itu dengan `transaction_date ≤ t`
- `Pemasukan(P) = Σ entries.amount` dari transaksi `INCOME` dalam `P`
- `Pengeluaran(P) = −Σ entries.amount` dari transaksi `EXPENSE` dalam `P` (refund otomatis mengurangi)
- `Arus kas bersih(P) = Pemasukan(P) − Pengeluaran(P)`
- `Saving rate(P) = Arus kas bersih / Pemasukan` (ditampilkan “–” jika Pemasukan = 0)
- `Expense ratio(P) = Pengeluaran / Pemasukan`

**Kekayaan**
- `Total aset = Σ max(saldo akun, 0) + Σ nilai pasar investasi + Σ sisa piutang`
- `Total liabilitas = Σ max(−saldo akun, 0) + Σ sisa utang`
  (saldo kartu kredit yang lebih bayar otomatis jadi aset; rekening yang minus otomatis jadi liabilitas)
- `Net worth = Total aset − Total liabilitas`
- `Debt-to-asset = Total liabilitas / Total aset`
- `Total tabungan = Σ saldo akun tipe SAVINGS`
- `Nilai investasi = Σ (qty × harga terakhir × kurs) + saldo kas di akun INVESTMENT` (nilai pasar portofolio juga ikut `Total aset`; BUY hanya memindahkan kas menjadi posisi, jadi tidak dobel)
- `Dana darurat (bulan) = Σ saldo akun is_liquid / rata-rata Pengeluaran 3 bulan terakhir`

**Investasi (metode harga rata-rata, sesuai praktik broker Indonesia)**
Diproses kronologis per aset:
- BUY: `cost += qty×price + fee + pajak`; `qty_held += qty`; `avg = cost / qty_held`
- SELL: `cost_out = avg × qty` (`cost` bila habis dijual); `proceeds = qty×price − fee − tax`; `realized += proceeds − cost_out`; `cost −= cost_out`; `qty_held −= qty` (ditolak jika qty melebihi kepemilikan)
- SPLIT rasio r: `qty_held ×= r`, cost tetap
- `Unrealized = qty_held × harga terakhir − cost`
- `Total return = realized + unrealized + dividen bersih` (fee sudah masuk ke cost/proceeds)
- `ROI sederhana = Total return / Σ biaya beli` (penyebut = jumlah seluruh BUY termasuk fee dan pajak; kosong bila 0). XIRR/TWR menyusul di fase analitik lanjutan. Aturan lengkap: [07-investasi.md](07-investasi.md).
- Saham Indonesia diinput per lot di UI (1 lot = 100 lembar), disimpan dalam lembar.

**Budget**
- `Terpakai = Pengeluaran` di kategori budget beserta subkategorinya, dalam periode budget
- `Sisa = Budget − Terpakai`; `Persentase = Terpakai / Budget`
- Peringatan saat `≥ alert_threshold_pct` (default 80%), status melebihi saat `> 100%`

**Savings goal**
- `Terkumpul = Σ savings_contributions.amount`
- `Kekurangan = max(0, Target − Terkumpul)`
- `Bulan tersisa = max(1, selisih bulan dari hari ini ke deadline, dibulatkan ke atas)`
- `Tabungan per bulan yang dibutuhkan = Kekurangan / Bulan tersisa`
- `Estimasi tercapai = hari ini + Kekurangan / rata-rata kontribusi bulanan 3 bulan terakhir` (tidak ditampilkan jika rata-rata ≤ 0)

**Utang**
- `Sisa = Pokok − Σ debt_payments.principal_amount`; `Progres = 1 − Sisa / Pokok`

**Rekonsiliasi**
- `Selisih = Saldo asli (input user) − Saldo(akun, tanggal cek)`

**Pembulatan**: disimpan 4 desimal; dibulatkan *half-up* hanya saat ditampilkan (IDR 0 desimal).

---

## 7. Ketergantungan antar modul

```
Auth ─► Profil & token API
  └─► Akun ─┬─► Kategori ─► Transaksi ─┬─► Rekonsiliasi
            │                          ├─► Quick capture (iOS Shortcut)
            │                          ├─► Dashboard
            │                          ├─► Recurring
            │                          ├─► Budget
            │                          ├─► Savings goal
            │                          └─► Utang/piutang
            └─► Harga aset + kurs ─► Investasi ─┐
                                                ▼
                          Riwayat net worth ─► Analitik ─► Insight
                                                        └─► Laporan (PDF/Excel)
```

Artinya: transaksi harus benar dulu sebelum modul lain dibangun di atasnya, dan analitik dikerjakan paling akhir karena membaca semua modul.

---

## 8. Roadmap implementasi

Setiap tahap mengikuti alur agent di `.claude/agents`: **planner → coder → tester → reviewer**, dan baru lanjut setelah reviewer menyetujui dan test lulus.

| Tahap | Isi | Selesai jika |
|---|---|---|
| **1. Analisis & arsitektur** ✅ | Dokumen ini | Disetujui |
| **2. ERD & schema** ✅ | `schema.prisma` lengkap, migrasi awal, `docs/02-database.md`, seed kategori default | Migrasi jalan di Postgres Docker; constraint & index terverifikasi |
| **3. Setup proyek** ✅ | Next.js + TS + Tailwind + shadcn/ui, Docker Compose, Prisma, Vitest, ESLint, struktur folder, `money.ts`/`dates.ts`/`errors.ts`/`api-handler.ts`, layout sidebar + nav mobile | `pnpm dev`, `pnpm test`, `pnpm lint`, `pnpm typecheck` lulus |
| **4. Autentikasi** ✅ | Better Auth, login/logout/registrasi, profil, ganti password, proteksi route, token API | Route `(app)` dan `/api/v1` menolak akses tanpa sesi/token; test isolasi user |
| **5. Akun & transaksi** ✅ | CRUD akun, kategori (+subkategori), pemasukan/pengeluaran/transfer (+biaya), saldo awal, pencarian/filter/sortir, lampiran struk, **rekonsiliasi**, **quick capture + panduan iOS Shortcut & Back Tap** | Test saldo, transfer atomik, idempotensi, rekonsiliasi; Shortcut berhasil mencatat dari iPhone |
| **6. Dashboard** ✅ | 10 kartu metrik, grafik, filter tanggal, transaksi terbaru | Angka dashboard cocok dengan perhitungan manual pada data seed |
| **7. Budget, goal, utang, recurring** ✅ | Budget (mingguan/bulanan/custom) + notifikasi, savings goal, utang/piutang + jadwal cicilan, transaksi berulang + cron | Test rumus budget/goal/utang; job recurring idempoten |
| **8. Investment tracker** ✅ | Aset, buy/sell/dividen/split, harga & kurs manual, avg cost, realized/unrealized P/L, alokasi | Test replay posisi termasuk kasus jual sebagian, split, koreksi transaksi lama |
| **9. Analitik, insight, laporan** ✅ | Metrik kesehatan keuangan, perbandingan bulanan/tahunan, net worth history, insight rule-based, export PDF/Excel, endpoint Power Query | Setiap metrik menampilkan rumusnya; export terbuka benar di Excel |
| **10. Testing & deployment** (berjalan) | E2E Playwright, audit keamanan (`/security-review`), backup DB terjadwal, deploy. Panduan: [09-deploy.md](09-deploy.md) | App online, backup teruji dipulihkan, Shortcut jalan di jaringan seluler |

Di luar cakupan v1 (Fase 6 spesifikasi): asisten AI, scan struk, API pasar/bank, multi-user penuh. Arsitektur di atas sudah menyiapkan titik masuknya (`InsightRule`, `PriceProvider`, `StorageProvider`, `user_id` di semua tabel).

---

## 9. Pertanyaan terbuka (dengan default yang saya usulkan)

1. **Hosting.** Back Tap dari iPhone hanya bisa jalan kalau app bisa diakses dari HP.
   **Diputuskan (Tahap 10): Vercel Hobby (app, region Singapura) + Neon (PostgreSQL 17, AWS Singapura)**, lampiran di database, semua paket gratis tanpa kartu pembayaran, domain `*.vercel.app`. Mulai dari database kosong. Backup `pg_dump` terenkripsi harian sebagai artifact GitHub Actions (disimpan 30 hari), setiap backup langsung diuji dipulihkan. Cloudflare R2 sempat direncanakan tetapi dibatalkan karena aktivasinya meminta kartu pembayaran. Langkah pemasangan: [09-deploy.md](09-deploy.md). (Alternatif yang tidak dipilih: VPS dengan Docker, atau laptop + Tailscale.)
2. **Bahasa antarmuka.** Default: **Bahasa Indonesia**, kode & nama tabel dalam Bahasa Inggris.
3. **Kategori default.** Default: daftar dari spesifikasi diterjemahkan, ditambah *Biaya Admin & Bank* dan *Bunga*. Kategori “Top Up” sengaja tidak dibuat karena top up sudah ditangani tipe TRANSFER.
4. **Nama config di `.claude/launch.json`** masih `umkm-dev` (sisa proyek lain). Akan diganti menjadi `finora-dev` di Tahap 3.
