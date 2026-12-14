# Finora: Analitik, insight, dan laporan (Tahap 9)

Halaman **Analitik** (`/analytics`) dan **Laporan** (`/reports`). Semua angka dihitung ulang dari ledger saat diminta (tidak ada angka turunan yang disimpan, tanpa migrasi DB). Kode: `src/server/modules/analytics` (kalkulasi murni di `analytics.calculations.ts`, teks rumus di `analytics.formulas.ts`), `src/server/modules/insights`, `src/server/modules/reports`, UI di `src/app/(app)/analytics` dan `src/app/(app)/reports`.

Aturan angka sama dengan bagian lain: uang = string 4 desimal, rasio = string 6 desimal (pecahan, 0,3 = 30%), jumlah bulan = string 2 desimal, tanggal ISO, bulan `YYYY-MM`. Tidak ada angka uang bertipe number di API.

## 1. Bulan referensi dan jendela perhitungan

- **Bulan referensi R** = `?month=YYYY-MM`, default bulan ini (zona Asia/Jakarta). R tidak boleh melebihi bulan ini: API menjawab `400`; halaman web menampilkan bulan ini disertai pesan.
- **asOf** = min(akhir R, hari ini). Saldo dan kekayaan memakai kurs pada asOf.
- **Jendela W** = 3 bulan kalender **penuh** yang berakhir di bulan selesai terakhir yang <= R. Contoh: R = Des 2026 (berjalan) memakai Sep, Okt, Nov; R = Okt 2026 memakai Agu, Sep, Okt. Bulan berjalan sengaja tidak ikut agar metrik tidak bias oleh bulan yang belum selesai.
- **n** = jumlah bulan di W yang jatuh pada atau setelah **bulan pertama yang dihitung** (0..3). Bulan pertama yang dihitung = bulan transaksi pemasukan/pengeluaran pertama, **kecuali** pencatatan (transaksi apa pun, termasuk saldo awal) baru dimulai di tengah bulan itu: bulan yang tidak penuh dilewati, dan transaksinya juga tidak ikut dijumlah di W. Tanpa aturan ini, user yang mulai mencatat tanggal 25 akan mendapat rata-rata pengeluaran dari beberapa hari saja (dana darurat terbaca puluhan bulan). UI menulis "berdasarkan n bulan"; `n = 0` berarti belum ada data di jendela (metrik berbasis arus kas "belum dapat dihitung").
- **Transaksi bertanggal masa depan** (setelah hari ini) tidak dihitung di mana pun: arus kas, perbandingan, tabel tahunan, laporan, dan Power Query berhenti di hari ini, sama seperti kekayaan.
- Pemasukan_W dan Pengeluaran_W memakai definisi dashboard: refund mengurangi pengeluaran, transfer dan penyesuaian saldo (ADJUSTMENT) tidak dihitung, kurs pada tanggal transaksi. Mata uang tanpa kurs tidak ikut dihitung dan tercantum di `missingRates` (halaman menampilkan peringatan bertaut ke `/investments/rates`).

## 2. Metrik kesehatan keuangan

Lima metrik, **tanpa skor gabungan**. Setiap metrik pada respons memuat `formula`, `inputs` (angka yang dipakai), `thresholds`, dan `note`; UI menampilkannya di bagian "Rumus dan perhitungan" tiap kartu, dan Excel/PDF memuat teks yang sama. Teks rumus berasal dari satu sumber: `METRIC_DEFINITIONS` di `analytics.formulas.ts`. Status selalu ditulis sebagai teks (Baik, Cukup, Perlu perhatian, Informasi, Belum dapat dihitung), bukan hanya warna.

| Metrik | Rumus | Kasus tepi | Ambang |
|---|---|---|---|
| Saving rate | (Pemasukan − Pengeluaran) ÷ Pemasukan, atas jendela W | Pemasukan <= 0: belum dapat dihitung. Nilai negatif dimungkinkan | Baik >= 20% · Cukup 10% sampai < 20% · Perlu perhatian < 10% |
| Dana darurat (bulan) | Saldo akun likuid ÷ (Pengeluaran_W ÷ n) | Rata-rata pengeluaran <= 0: belum dapat dihitung. Saldo negatif dianggap 0. Akun arsip ikut dihitung | Baik >= target · Cukup >= target/2 · Perlu perhatian < target/2 (target dari profil, default 6 bulan). Input menampilkan kekurangan = target × rata-rata − saldo likuid |
| Rasio utang terhadap aset | Total liabilitas ÷ Total aset (definisi dashboard, per asOf) | Aset 0 dan liabilitas 0: belum dapat dihitung. Aset 0 dan liabilitas > 0: Perlu perhatian, nilai kosong ("Aset 0") | Baik <= 30% · Cukup <= 50% · Perlu perhatian > 50% |
| Rasio cicilan utang | (Σ pokok + Σ bunga pembayaran utang dalam W) ÷ Pemasukan_W | Pemasukan 0: belum dapat dihitung. Tanpa utang: 0% (Baik). Hanya utang PAYABLE yang tidak dihapusbukukan; kurs tanggal bayar. Pembayaran kartu kredit (transfer) tidak termasuk | Baik <= 30% · Cukup <= 40% · Perlu perhatian > 40% |
| Porsi investasi | Nilai investasi (kas akun Investasi + nilai pasar portofolio) ÷ Total aset | Aset 0: belum dapat dihitung | Informasi saja, tanpa ambang |

Akun dihitung "likuid" bila `is_liquid` aktif dan ikut kekayaan bersih (`include_in_net_worth`).

## 3. Perbandingan periode

`GET /api/v1/analytics?month=` mengembalikan tiga perbandingan, masing-masing untuk pemasukan, pengeluaran, arus kas bersih, dan saving rate:

- **MoM**: R dibanding bulan sebelumnya.
- **YoY**: R dibanding bulan yang sama tahun lalu.
- **YTD**: awal tahun R sampai akhir R dibanding periode yang sama tahun lalu.

Bila R masih berjalan, periode sekarang berhenti di hari ini dan periode pembanding dipotong ke jumlah hari yang sama (`truncated: true`; pola `comparablePrevious` dashboard). `diff = sekarang − pembanding`; `change = diff ÷ |pembanding|` (kosong bila pembanding 0). Untuk saving rate `diff` dalam **poin rasio** dan `change` selalu kosong.

**Per kategori** (kategori induk, pemasukan dan pengeluaran): `current`, `previous` (bulan lalu), `sameMonthLastYear`, `diffMoM`, `changeMoM`, `changeYoY`, diurutkan dari |diffMoM| terbesar. Kategori yang hanya ada di satu sisi muncul dengan 0.

**Tabel tahunan**: 12 bulan tahun R dan tahun sebelumnya (pemasukan, pengeluaran, bersih, saving rate) beserta total tahun; UI menambah grafik batang arus kas bersih dua tahun.

## 4. Insight

Insight dihitung **on-the-fly** (tidak disimpan, tidak ada dismiss) oleh aturan tetap, bukan AI. Setiap insight memuat judul, penjelasan, tingkat (`positive | info | warning`), rumus, dan fakta berangka. Ambang ada di `insights.config.ts`. Urutan: warning, positive, info; di dalam tingkat yang sama diurutkan dari dampak terbesar. Key ganda dibuang.

| Aturan | Pemicu | Tingkat | Notifikasi |
|---|---|---|---|
| `category-spike` | Pengeluaran kategori induk pada bulan selesai terakhir >= 130% rata-rata 3 bulan sebelumnya (dibagi jumlah bulan yang ada datanya; tanpa riwayat dilewati) **dan** selisih >= max(5% rata-rata pemasukan bulanan di W, batas minimum nominal per mata uang dasar: IDR 100.000, JPY 1.000, KRW 10.000, lainnya 10 unit; tanpa konversi kurs, lihat `insights.config.ts`). Maksimal 3, urut selisih | warning | ya |
| `monthly-deficit` | Arus kas bersih bulan selesai terakhir < 0 | warning | ya |
| `saving-rate` | < 10% warning; >= 20% positive | warning/positive | tidak |
| `emergency-fund` | < target warning (dengan kekurangan); >= target positive | warning/positive | tidak |
| `debt-to-asset` | > 50% | warning | tidak |
| `net-worth-trend` | Perubahan net worth bulan selesai terakhir >= +5% positive, <= −5% warning; net worth akhir bulan tertinggi dalam 12 bulan terakhir (13 titik konteks) positive | positive/warning | tidak |
| `goal-off-track` | Tujuan tabungan ACTIVE yang `onTrack === false`. Memuat detail perencanaan (nama tujuan, kekurangan), jadi lewat token API hanya muncul bila token juga punya `planning:read` (sesi web selalu) | warning | tidak |
| `missing-rates` | Ada mata uang tanpa kurs (bertaut `/investments/rates`) | info | tidak |

Budget tidak diulang di sini (sudah ada notifikasi Tahap 7).

**Notifikasi.** Hanya aturan `notify` (`category-spike`, `monthly-deficit`) yang dikirim, oleh job harian (`runUserJobs`, langkah keempat setelah recurring, budget, utang; punya try/catch sendiri sehingga kegagalan insight tidak menghentikan langkah lain). Notifikasi bertipe `INSIGHT` dengan `dedupeKey = "insight:" + key` dan key memuat bulan (mis. `monthly-deficit:2026-11`, `category-spike:<categoryId>:2026-11`), sehingga satu kejadian hanya satu notifikasi per bulan walau job berjalan berulang. `data.href` = `/analytics`. Karena berbasis bulan yang sudah selesai, notifikasi tidak berubah-ubah selama bulan berjalan.

## 5. Riwayat net worth

`GET /api/v1/analytics/net-worth?range=1y|3y|5y|10y` (default `1y`): akhir tiap bulan, titik terakhir = hari ini (12/36/60/120 titik); bulan sebelum ada data dibuang. Tiap titik: `assets`, `liabilities`, `netWorth`, `portfolioValue`, `debtPayable`, `debtReceivable`. Ringkasan: net worth terbaru, perubahan 1 bulan, perubahan 12 bulan (kosong bila belum ada data saat itu), dan titik tertinggi.

Dashboard dan analitik memakai kode yang sama (`analytics/net-worth.ts`), jadi angkanya identik. Riwayat saldo dihitung dengan satu query `SUM(amount)` per akun per hari lalu dijumlahkan kumulatif, sehingga biaya mengikuti jumlah entry, bukan titik × entry.

## 6. Laporan

Semua unduhan memakai sesi web (cookie) atau token ber-scope `reports:read`, bersifat `Content-Disposition: attachment`, dan `Cache-Control: no-store`. Satu sumber data (`ReportData`) dipakai Excel dan PDF.

### Excel

`GET /api/v1/reports/excel?from=YYYY-MM&to=YYYY-MM` (default 12 bulan sampai bulan ini, maksimal 36 bulan). File `finora-laporan-<from>_<to>.xlsx`. Sheet:

1. **Ringkasan**: periode, mata uang dasar, waktu dibuat (WIB), tabel metrik (nilai, status, rumus, input), kekayaan akhir rentang, insight, catatan mata uang tanpa kurs.
2. **Bulanan**: bulan, pemasukan, pengeluaran, arus kas bersih, saving rate, aset, liabilitas, net worth.
3. **Kategori**: jenis, kategori, satu kolom per bulan, total.
4. **Net worth**: tanggal, aset, liabilitas, net worth, portofolio, utang, piutang.
5. **Transaksi**: hanya bila token/sesi juga punya akses `transactions:read` (sesi web selalu): tanggal, tipe, deskripsi, akun, kategori, induk, mata uang, jumlah, jumlah dalam mata uang dasar. Maksimal 50.000 baris (workbook dibangun di memori); lebih dari itu `400` dengan pesan untuk mempersempit rentang.

Format: angka disimpan sebagai **angka** (bukan teks) sehingga bisa dijumlahkan; konversi ke double hanya di `xlsx.ts` (batas presisi double dicatat di kode). IDR berformat `#,##0`, mata uang lain 2 desimal; rasio berupa pecahan berformat `0.0%`; tanggal bertipe tanggal (`dd/mm/yyyy`); kolom bulan = tanggal 1 berformat bulan-tahun. Header tebal, baris pertama dibekukan, ada autofilter. Teks (misalnya deskripsi diawali `=`) selalu ditulis sebagai string, tidak pernah rumus, sehingga tidak ada risiko formula injection. Jumlah tanpa kurs dibiarkan kosong.

### PDF

`GET /api/v1/reports/pdf?month=YYYY-MM` (default bulan ini). File `finora-laporan-<month>.pdf`, A4 portrait, satu bulan: kekayaan; arus kas dengan MoM dan YoY; metrik beserta rumus dan input; 10 kategori pengeluaran teratas; net worth 12 bulan (tabel); insight. Tanpa grafik. Font Noto Sans (OFL) dibundel di `src/server/modules/reports/fonts/` karena font bawaan PDF tidak punya sebagian simbol.

**Penggantian simbol di PDF.** Font Noto Sans Latin yang dibundel tidak memuat beberapa simbol matematika, sehingga di PDF (hanya di PDF) simbol diganti padanan teks: `Σ` menjadi "Jumlah", `≥` menjadi `>=`, `≤` menjadi `<=`, `→` menjadi `->`, `≈` menjadi `~`. Excel dan UI memakai simbol aslinya. Tanda minus (−), pembagian (÷), dan perkalian (×) tersedia di font dan tidak diganti.

### Kode status

`401` belum login/token tidak valid (termasuk token yang dikirim lewat query string), `403` scope kurang, `422` format parameter salah (bulan bukan `YYYY-MM`, `range` tidak dikenal, `limit` di luar 1..5000), `400` parameter valid tetapi melanggar aturan (`from` > `to`, bulan melebihi bulan ini, rentang melebihi batas, kursor rusak, sheet Transaksi melebihi 50.000 baris), `200` sukses.

## 7. Power Query (Excel)

Dataset JSON datar untuk Excel desktop, semua `GET`, bentuk `{ "data": { "items": [...], "nextCursor": null } }`. Uang = string 4 desimal, rasio = string 6 desimal, tanggal ISO.

| Dataset | Endpoint | Scope | Parameter |
|---|---|---|---|
| Bulanan | `/api/v1/reports/monthly` | `reports:read` | `from`, `to` (`YYYY-MM`, default 12 bulan, maks 120 bulan) |
| Kategori per bulan | `/api/v1/reports/categories` | `reports:read` | `from`, `to` (`YYYY-MM`) |
| Net worth | `/api/v1/reports/net-worth` | `reports:read` | `range` (`1y`, `3y`, `5y`, `10y`) |
| Transaksi | `/api/v1/reports/transactions` | `reports:read` **dan** `transactions:read` | `from`, `to` (tanggal, maks sekitar 10 tahun), `limit` 1..5000 (default 1000), `cursor` |

Dataset transaksi memakai paginasi keyset `(tanggal, id entry)`; `nextCursor` berisi kursor opak (`null` di halaman terakhir). Satu baris per entry: `entryId`, `transactionId`, `date`, `type`, `source`, `description`, `account`, `accountType`, `category`, `parentCategory`, `currency`, `amount`, `amountBase` (kosong bila mata uang tanpa kurs).

Halaman **Laporan** menyediakan template M siap tempel (`buildPowerQueryM`) dengan alamat server diambil dari alamat halaman. Token **tidak pernah** berada di template maupun query string; dibaca dari parameter M `FinoraToken` dan dikirim lewat header `Authorization: Bearer`. Template memakai `Table.TransformColumnTypes(..., "en-US")` agar angka desimal terbaca benar apa pun pengaturan regional Excel.

Agar tabel mudah dibaca, template juga memberi tipe dan judul per kolom (`Table.RenameColumns`):

- Uang dalam mata uang dasar: `Currency.Type`, sehingga Excel menampilkan pemisah ribuan. Simbolnya mengikuti pengaturan regional Windows, bukan mata uang dasar Finora.
- Saving rate: `Percentage.Type`, tampil sebagai persen.
- Bulan dan tanggal: `date`.
- `amount` transaksi (mata uang asli akun, bisa campuran) tetap angka biasa, ditemani kolom "Mata uang".
- Jenis kategori diterjemahkan (`INCOME` → Pemasukan, `EXPENSE` → Pengeluaran), sama dengan sheet Excel export.
- Judul kolom berbahasa Indonesia, sama dengan sheet Excel export. Kolom ID teknis ditaruh paling kanan.
- Nama field di JSON API tidak berubah.

Langkah di Excel:

1. Buat token di **Pengaturan > Token API** dengan scope sesuai dataset (token hanya tampil sekali).
2. **Data > Get Data > From Other Sources > Blank Query > Advanced Editor**, tempel kode M.
3. **Home > Manage Parameters > New Parameter**: nama `FinoraToken`, tipe Text, isi dengan token.
4. **Close & Load**. Bila diminta kredensial pilih **Anonymous** (autentikasi sudah lewat header); tingkat privasi Organizational atau Private.
5. Perbarui lewat **Data > Refresh All**.
6. Peringatan: token **tersimpan di dalam workbook**. Jangan bagikan file; cabut token di Pengaturan bila bocor. Excel Online tidak dapat me-refresh query dengan header khusus, dan Power BI tidak termasuk cakupan.

## 8. Antarmuka

- `/analytics`: filter bulan (`?month=`), kartu metrik dengan rumus, insight, MoM/YoY/YTD, tabel kategori, tabel dan grafik tahunan, riwayat net worth dengan pilihan rentang (`?range=`), serta peringatan kurs. Tiap grafik punya "Lihat sebagai tabel". Tabel lebar bisa digulir horizontal di layar sempit.
- `/reports`: unduh Excel (rentang bulan) dan PDF (satu bulan) lewat tautan unduh biasa, plus panduan Power Query dengan kode M yang bisa disalin.
- `GET /api/v1/analytics?month=` mengembalikan metrik, perbandingan, kategori, tabel tahunan, dan insight; `GET /api/v1/analytics/net-worth?range=` mengembalikan riwayat. Keduanya dengan sesi atau token `reports:read`.

## 9. Keputusan tidak memakai snapshot

Tabel `net_worth_snapshots` tetap ada di skema tetapi **tidak dipakai**. Alasan: seluruh riwayat (saldo, utang, nilai pasar portofolio dengan harga dan kurs per tanggal) sudah bisa dihitung ulang dari ledger dan `investment_transactions`; snapshot akan menjadi salinan kedua yang bisa menyimpang saat transaksi lama diedit atau dihapus, dan menambah job serta migrasi tanpa manfaat nyata. Dengan query per hari yang diringkas (bagian 5), menghitung ulang 120 titik masih cukup cepat. Bila suatu saat performa tidak lagi cukup, snapshot dapat ditambahkan sebagai cache yang dapat dibangun ulang, bukan sumber kebenaran.
