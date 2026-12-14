# Finora: Perencanaan (Tahap 7)

Budget, tujuan tabungan, utang/piutang, dan transaksi berulang, plus notifikasi dan job harian. Seperti bagian lain, tidak ada angka turunan yang disimpan: progres budget, jumlah terkumpul, dan sisa utang selalu dihitung dari data aslinya. Kode: `src/server/modules/{budgets,goals,debts,recurring,notifications}`.

## 1. Budget

**Periode** berjangkar ke `start_date` (bukan kalender):

| Jenis | Periode ke-k |
|---|---|
| `WEEKLY` | blok 7 hari: `[start + 7k, start + 7k + 6]` |
| `MONTHLY` | `[addMonths(start, k), addMonths(start, k+1) − 1]`; `start` wajib tanggal 1–28 |
| `CUSTOM` | satu periode `[start_date, end_date]`, tidak pernah berulang (`end_date` wajib) |

`is_repeating = false` pada WEEKLY/MONTHLY = hanya satu periode sejak `start_date`. Tanggal acuan sebelum `start_date` menampilkan periode pertama berstatus **Belum mulai**; sesudah `end_date` menampilkan periode terakhir (dipotong di `end_date`) berstatus **Berakhir**. Halaman memilih periode lewat `?date=`.

**Terpakai** = −Σ entry transaksi `EXPENSE` yang belum dihapus, berkategori salah satu kategori budget **atau subkategorinya**, dengan tanggal dalam periode. Refund mengurangi; biaya transfer anak ikut bila kategorinya tercakup. Mata uang lain dikonversi dengan kurs pada tanggal transaksi (mata uang tanpa kurs dilaporkan di `missingRates`).

- Limit per kategori (`budget_categories.amount`) opsional; terpakai per baris = kategori + anak-anaknya. Memilih induk bersamaan dengan anaknya ditolak (akan terhitung dobel). Σ limit kategori yang melebihi total budget hanya peringatan di UI.
- `ratio = terpakai ÷ amount`. Status: **Aman** bila `ratio < threshold`, **Hampir habis** (`WARNING`) bila `ratio ≥ threshold/100`, **Terlampaui** (`EXCEEDED`) bila `ratio > 1`. Ambang bawaan dari `user_profiles.budget_alert_threshold_pct` (80%) dan bisa diubah per budget.
- Sisa = `amount − terpakai` (bisa negatif). Persentase di UI memakai `formatPercent(String(ratio), 0)`, bar progres selalu disertai teks persen dan status (bukan hanya warna).
- Hapus: arsipkan (riwayat tetap) atau hapus permanen. Kategori yang masih dipakai budget tidak bisa dihapus.

## 2. Tujuan tabungan

- Hanya mata uang dasar. `linked_account_id` opsional (wajib bermata uang dasar).
- Kontribusi `{direction: DEPOSIT|WITHDRAWAL, amount > 0}` disimpan bertanda (+/−). `withTransfer = false` (bawaan) = pencatatan progres saja. `withTransfer = true` membuat transfer di transaksi DB yang sama (setoran: akun lawan → akun tertaut; penarikan: akun tertaut → akun lawan) dan mengisi `transaction_id`. Transfer itu tidak bisa diubah dari modul transaksi; hapus lewat kontribusinya.
- Penarikan melebihi dana terkumpul ditolak; tujuan `CANCELLED` tidak menerima kontribusi.
- `collected = Σ kontribusi` (yang transfernya belum dihapus). Status otomatis **Tercapai** (`ACHIEVED`, + notifikasi `goal:<id>:achieved`) saat `collected ≥ target`, dan kembali **Berjalan** bila turun di bawah target. **Dibatalkan** hanya manual. Transfer kontribusi (`idempotencyKey = goal:<contributionId>`) tidak bisa diubah, dihapus, atau dipulihkan dari halaman Transaksi; kelola lewat halaman Tujuan Tabungan.
- `shortfall = max(0, target − collected)`; `monthsLeft = max(1, monthsUntilCeil(hari ini, deadline))`; `requiredPerMonth = shortfall ÷ monthsLeft`; `avg3m = Σ kontribusi 3 bulan terakhir ÷ 3`; `estimatedDate = hari ini + ceil(shortfall ÷ avg3m) bulan` (kosong bila `avg3m ≤ 0`, sudah tercapai, atau > 100 tahun); `onTrack = estimatedDate ≤ deadline` (hanya lencana).

## 3. Utang & piutang

`PAYABLE` = utang (saya berutang), `RECEIVABLE` = piutang (orang berutang ke saya).

**Sisa** = `pokok − Σ pokok pembayaran` (tidak disimpan). **Progres** = `1 − sisa ÷ pokok`. Status: `ACTIVE` → `PAID` otomatis saat sisa 0 (kembali `ACTIVE` bila pembayaran dihapus); `WRITTEN_OFF` (dihapusbukukan) manual dan **dikeluarkan dari kekayaan**.

### Aturan pencatatan

| Kejadian | Pencatatan |
|---|---|
| Pencairan (opsional, `disbursementAccountId`) | Satu transaksi `DEBT` pada `start_date`: utang **+pokok** di akun, piutang **−pokok**. Tersimpan di `debts.disbursement_transaction_id`. Akun harus aktif, mata uang sama, bukan kartu kredit/paylater (liabilitas akan terhitung dobel). Tanpa akun = utang lama tanpa arus kas |
| Bayar pokok (+bunga) | `DEBT` (utang **−pokok**, piutang **+pokok**) berkunci `debtpay:<paymentId>`. Bunga > 0 → transaksi anak (`parent_id`) `EXPENSE` kategori `INTEREST_EXPENSE` (utang) atau `INCOME` kategori `INTEREST_INCOME` (piutang) |
| Bayar bunga saja (pokok 0) | Satu transaksi `EXPENSE`/`INCOME` bunga berkunci `debtpay:<paymentId>`; `debt_payments.transaction_id` menunjuk ke situ |
| Hapus pembayaran | Satu `$transaction`: baris `debt_payments` dihapus, transaksi + anak di-soft-delete, rekonsiliasi akun terkait `STALE`, audit, status dihitung ulang. Transaksi itu tidak bisa dipulihkan dari modul transaksi |

Pokok bukan pengeluaran/pemasukan, jadi tidak muncul di arus kas dashboard; hanya bunga yang muncul. Pokok yang dibayar melebihi sisa ditolak; pembayaran hanya untuk utang `ACTIVE`, pada/ setelah `start_date`, dengan akun aktif bermata uang sama; cicilan yang dipilih harus milik utang yang sama.

### Jadwal cicilan

- **FLAT** `{count 1–360, firstDueDate}`: jatuh tempo bulanan berjangkar ke tanggal pertama (31 Jan → 28/29 Feb → 31 Mar). `cicilan = pokok ÷ n + pokok × (bunga% ÷ 100) ÷ 12`, dibulatkan ke desimal tampilan mata uang; **cicilan terakhir menyerap selisih** sehingga `Σ cicilan = pokok + total bunga`. Bunga kosong/0 = cicilan pokok saja. Pokok yang terlalu kecil untuk jumlah cicilannya (cicilan ≤ 0 setelah pembulatan) ditolak. Tanggal mulai utang tidak bisa dimajukan melewati cicilan pertama; ganti jadwal dulu.
- **MANUAL** `[{dueDate, amount}]` (1–360, `dueDate ≥ start_date`), diurutkan menurut tanggal.
- Jadwal hanya bisa diganti bila belum ada pembayaran yang tertaut ke cicilan.
- **Status cicilan** (diturunkan, tidak disimpan; ditampilkan sebagai teks): `paid = Σ(pokok + bunga)` pembayaran bertaut cicilan itu. **Lunas** bila `paid ≥ cicilan`; **Terlambat** bila `jatuh tempo < hari ini` dan belum lunas; selain itu **Belum lunas** (termasuk jatuh tempo hari ini dan pembayaran sebagian). `paidAmount` ditampilkan di tabel jadwal.
- Form pembayaran menyarankan pemisahan pokok/bunga dari rumus FLAT (bunga bulanan = pokok awal × bunga% ÷ 1200) yang bisa diubah pengguna.

### Ubah dan hapus

- Bebas diubah: nama pihak, catatan, jatuh tempo, bunga. **Pokok, tanggal mulai, dan akun pencairan hanya bisa diubah sebelum ada pembayaran**; transaksi pencairan ditulis ulang (bukan ditambah).
- Hapus hanya bila belum ada pembayaran (pencairan di-soft-delete, jadwal ikut terhapus). Selain itu gunakan **Hapusbukukan**.

### Kekayaan di dashboard

Aset += Σ sisa piutang; liabilitas += Σ sisa utang (status `ACTIVE`/`PAID`, bukan `WRITTEN_OFF`), dikonversi dengan kurs pada tanggal posisi. Tidak dobel: pencairan menambah kas **dan** sisa utang, sehingga net worth tidak berubah; tanpa pencairan net worth turun sebesar pokok. Riwayat per titik: `sisa(t) = (start_date ≤ t ? pokok : 0) − Σ pokok pembayaran dengan payment_date ≤ t`. Respons dashboard menambah `wealth.debtPayable` dan `wealth.debtReceivable` (sudah termasuk dalam total liabilitas/aset). Piutang tidak masuk grafik alokasi aset.

## 4. Transaksi berulang

- Aturan `INCOME`/`EXPENSE` (akun + kategori) atau `TRANSFER` (akun asal + tujuan, tanpa biaya); `frequency` DAILY/WEEKLY/MONTHLY/YEARLY × `interval` 1–365; `start_date`, `end_date` opsional.
- Kejadian berjangkar ke `start_date`: harian `+k·i` hari, mingguan `+7·k·i`, bulanan `addMonths(start, k·i)`, tahunan `addMonths(start, 12·k·i)` (31 Jan → 28/29 Feb → 31 Mar; 29 Feb tahunan → 28 Feb).
- `next_run_date` = kejadian berikut yang belum dibuat; **Selesai** bila `end_date` ada dan `next_run_date > end_date`; **Dijeda** = `is_active = false`. Melanjutkan aturan melewati kejadian yang terlewat. Membuat aturan dengan `start_date` lampau tidak membuat transaksi masa lalu, kecuali `backfill: true` (UI menampilkan jumlah yang akan dibuat).
- Setiap kejadian = satu `$transaction` sendiri: kunci baris aturan (`FOR UPDATE`), lewati bila sudah berubah, lewati bila transaksi `(recurring_id, transaction_date)` sudah ada (unique mencakup yang di-soft-delete, jadi transaksi hasil generate yang dihapus pengguna **tidak dibuat ulang**), lalu buat transaksi (`source = RECURRING`) dan majukan `next_run_date`. Catch-up maksimal 400 kejadian per aturan per run (31 di jalur lazy, agar render halaman tidak tertahan; sisanya dilanjutkan cron, kunjungan berikutnya, atau tombol "Jalankan sekarang"). Aturan yang gagal karena error tak terduga dicatat di log dan dilewati; aturan lain serta langkah budget/utang tetap berjalan. Memperpanjang `end_date` aturan yang sudah selesai diperlakukan seperti melanjutkan: kejadian yang terlewat tidak dibuat mundur.
- Bila akun/kategori diarsipkan atau hilang, aturan dijeda otomatis dan notifikasi `SYSTEM` (`recurring-paused:<id>:<tanggal>`) dibuat.

### Pemicu: cron + lazy

1. **Cron** `GET /api/cron/daily` (`vercel.json`: `5 17 * * *` UTC = 00:05 WIB). Wajib header `Authorization: Bearer <CRON_SECRET>` (dibandingkan `timingSafeEqual`). `CRON_SECRET` tidak diset → **503**; salah/kurang → **401**. `CRON_SECRET` minimal 32 karakter, isi di environment Vercel (lihat `.env.example`). Menjalankan `runDailyJobs()` untuk semua pengguna; kegagalan satu pengguna dicatat dan tidak menghentikan yang lain.
2. **Lazy** `ensureUserJobs(userId)` dipanggil di layout `(app)` dan awal halaman ledger/perencanaan: `cache()` per request + throttle in-memory 15 menit per pengguna/hari + pre-check murah lewat indeks `(user_id, is_active, next_run_date)`; error ditelan dan dicatat. Agar data tetap mutakhir walau cron belum jalan (mis. development). Job penuh (termasuk peringatan budget dan jatuh tempo utang) dijalankan sekali per hari per pengguna pada kunjungan pertama; selebihnya hanya bila ada aturan berulang yang jatuh tempo.

`runUserJobs(userId)` berurutan: transaksi berulang → peringatan budget → jatuh tempo utang. Semua langkah idempoten.

## 5. Notifikasi

`notify(client, userId, items)` memakai `createMany(skipDuplicates)` dengan unique `(user_id, dedupe_key)`; kunci yang sama tidak membuat notifikasi baru. `data.href` dipakai untuk navigasi dari lonceng di header (badge menampilkan jumlah belum dibaca sebagai angka).

| Tipe | `dedupeKey` | Kapan |
|---|---|---|
| `BUDGET_WARNING` | `budget:<id>:<awalPeriode>:warning` | Ratio ≥ ambang; hanya periode yang memuat hari ini |
| `BUDGET_EXCEEDED` | `budget:<id>:<awalPeriode>:exceeded`; per kategori `budget:<id>:<kategori>:<awalPeriode>:exceeded` | Ratio > 100% (bila langsung melewati 100%, hanya EXCEEDED). Setelah transaksi dibuat/diubah/dihapus/dipulihkan dan di job harian |
| `DEBT_DUE` | `debt-due:<installmentId>`, `debt-overdue:<installmentId>`; tanpa jadwal `debt-due:<debtId>` / `debt-overdue:<debtId>` | Job harian: cicilan belum lunas yang jatuh tempo ≤ 3 hari, atau sudah lewat (kunci `overdue` terpisah). Cicilan terlambat hanya dinotifikasi satu per utang (yang paling awal); berikutnya muncul setelah itu lunas |
| `GOAL_ACHIEVED` | `goal:<id>:achieved` | Saat tujuan tercapai |
| `RECURRING_CREATED` | `recurring:<id>:<tanggalTerakhirDibuat>` | Satu per aturan per run |
| `SYSTEM` | `recurring-paused:<id>:<tanggal>` | Aturan dijeda otomatis |

## 6. API

Semua di bawah `/api/v1`, respons `{ data }` / `{ error }`. **GET** boleh memakai sesi atau token ber-scope **`planning:read`** ("Membaca budget, tujuan, utang, transaksi berulang"); **mutasi hanya sesi** (token ber-scope ini ditolak 401 untuk POST/PATCH/PUT/DELETE).

| Grup | Endpoint |
|---|---|
| Budget | `budgets` (GET, POST) · `budgets/[id]` (GET `?date=`, PATCH, DELETE) · `budgets/[id]/archive` (POST, DELETE) |
| Tujuan | `goals` · `goals/[id]` (GET, PATCH, DELETE) · `goals/[id]/contributions` (POST) · `goals/[id]/contributions/[contributionId]` (DELETE) |
| Utang | `debts` (GET, POST) · `debts/[id]` (GET, PATCH, DELETE) · `debts/[id]/status` (PATCH `ACTIVE`/`WRITTEN_OFF`) · `debts/[id]/installments` (PUT FLAT\|MANUAL) · `debts/[id]/payments` (POST) · `debts/[id]/payments/[paymentId]` (DELETE) |
| Berulang | `recurring` (GET, POST) · `recurring/[id]` (GET, PATCH termasuk `isActive`, DELETE) · `recurring/run` (POST, sesi) |
| Notifikasi | `notifications` (GET `?unread=&limit=`) · `notifications/read` (POST `{ids}` atau `{all: true}`) |
| Cron | `GET /api/cron/daily` (bukan v1; hanya `CRON_SECRET`) |

Nominal selalu string desimal (mis. `"12500.50"`); bunga utang string `0`–`100` maksimal 4 desimal.
