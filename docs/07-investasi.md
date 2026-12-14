# Finora: Investasi (Tahap 8)

Pelacak portofolio: aset, transaksi beli/jual/dividen/split, harga manual, kurs manual per user, dan metrik (nilai pasar, unrealized, realized, dividen, ROI). Seperti bagian lain, **tidak ada angka posisi yang disimpan**: kuantitas, biaya, dan laba selalu dihitung ulang (replay) dari `investment_transactions`. Kode: `src/server/modules/investments` (kalkulasi murni di `investments.calculations.ts`), `src/server/modules/fx`, `src/lib/quantity.ts`, UI di `src/app/(app)/investments`.

## 1. Aset

- Aset wajib berada di akun bertipe **Investasi** (RDN/broker/exchange), aktif, milik user. Mata uang aset = mata uang akun (dijaga composite FK `(account_id, user_id, currency)`).
- Field: kelas aset (`ID_STOCK`, `US_STOCK`, `ETF`, `MUTUAL_FUND`, `BOND`, `SUKUK`, `GOLD`, `CRYPTO`, `DEPOSIT`, `OTHER`), simbol (opsional, huruf besar), nama, satuan, catatan. Unik per `(akun, kelas, simbol)`; duplikat → 409.
- Satuan bawaan per kelas: saham/ETF = lembar (`SHARE`), reksa dana = `UNIT`, emas = `GRAM`, kripto = `COIN`, obligasi/sukuk/deposito = `NOMINAL`.
- Ubah: nama, simbol, kelas, catatan kapan saja; akun dan satuan hanya bila belum ada transaksi. Hapus hanya bila belum ada transaksi. **Arsip** hanya bila kuantitas akhir 0 (setelah semua transaksi, termasuk yang bertanggal di masa depan); aset arsip tetap dihitung di riwayat kekayaan. Di halaman Portofolio baris aset arsip disembunyikan (`includeArchived` untuk menampilkannya), tetapi **total dan alokasi selalu mencakup semua aset**, sehingga untung/rugi terealisasi dan dividen dari aset yang sudah dijual habis tidak hilang dari ringkasan.

## 2. Aturan pencatatan per tipe

Setiap transaksi investasi = satu baris `investment_transactions`, ditambah (bila ada pergerakan kas) satu transaksi ledger berkunci `invest:<investmentTxId>` (sumber `MANUAL`). Awalan `invest:` dicadangkan sistem.

| Tipe | Input | Ledger | Efek |
|---|---|---|---|
| `BUY` | kuantitas, harga, fee, pajak, `withCashFlow` (bawaan true) | `INVESTMENT`: akun aset −(gross + fee + pajak), tanpa kategori | `gross = round4(qty × harga)`; fee dan pajak masuk biaya beli |
| `SELL` | kuantitas, harga, fee, pajak | `INVESTMENT`: +(gross − fee − pajak) | ditolak bila hasil bersih < 0 atau qty melebihi kepemilikan |
| `DIVIDEND` | `grossAmount`, pajak, fee | `INCOME` kategori sistem `DIVIDEND`: +(gross − pajak − fee), harus > 0 | masuk **pemasukan** dashboard; baris `investment_transactions.transaction_id` menunjuk transaksi INCOME itu |
| `SPLIT` | rasio > 0 (5 = 1:5, 0,2 = reverse split) | tidak ada | kuantitas × rasio (dibulatkan 10 desimal), biaya tetap |

- `BUY` dengan `withCashFlow = false` = aset lama/pindahan: tanpa ledger (`transaction_id` kosong). `BUY` bernilai total kas 0 (hadiah/bonus) otomatis tanpa ledger.
- Fee dan pajak jual-beli **bukan pengeluaran**: masuk biaya beli atau mengurangi hasil jual. BUY/SELL tidak pernah masuk pemasukan/pengeluaran (arus kas dashboard tidak berubah); hanya dividen yang jadi pemasukan.
- `INTEREST` dan `FEE` ada di enum database tetapi ditolak (422) di Tahap 8.
- Transaksi dengan `invest:` tidak bisa diubah, dihapus, atau dipulihkan lewat modul transaksi (409); kelola dari halaman aset.

## 3. Satuan dan lot

- Kuantitas disimpan dalam **satuan dasar** (lembar, unit, gram, koin). Saham Indonesia diinput per lot di UI (1 lot = 100 lembar; ada opsi lembar); **API selalu dalam lembar**.
- Batas: kuantitas > 0 maksimal 10 desimal; harga ≥ 0 maksimal 8 desimal; kurs maksimal 10 desimal; rasio split maksimal 8 desimal. Untuk `NOMINAL`, harga adalah harga per 1 satuan nominal.
- Format angka di API (string): uang 4 desimal, kuantitas 10, harga/rata-rata 8, kurs 10, rasio 6.
- Tampilan kuantitas saham Indonesia: "2 lot (200 lembar)".

## 4. Replay dan urutan dalam hari yang sama

Urutan: `trade_date` naik; dalam hari yang sama **SPLIT lebih dulu**, lalu `created_at`, lalu `id`. Record yang transaksi ledger-nya sudah dihapus diabaikan. Hitungan memakai presisi penuh (Decimal); pembulatan hanya di keluaran.

- BUY: `cost += gross + fee + pajak`; `qty += q`; `invested += gross + fee + pajak`.
- SELL: ditolak bila `q > qty`. `costOut = cost × q / qty`, atau `cost` bila `q == qty`. `realized += hasil bersih − costOut`. Rata-rata tidak berubah oleh penjualan sebagian; jual habis lalu beli lagi mereset biaya.
- SPLIT: `qty ×= rasio` lalu dibulatkan ke 10 desimal (half-up, skala kolom kuantitas) agar "jual semua" bisa membuat posisi tepat 0; `cost` tetap. DIVIDEND: `dividends += net`.
- **Keterbatasan reverse split tak habis dibagi**: rasio disimpan sebagai satu angka 8 desimal, jadi reverse split 3:1 harus diisi 0,33333333 dan 300 lembar menjadi 99,999999 (bukan 100). Bila perlu angka bulat, koreksi sisa pecahannya dengan transaksi jual kecil atau catat ulang posisinya. Penyimpanan rasio sebagai pasangan `N : M` di luar cakupan Tahap 8.

## 5. Validasi koreksi

Setiap tambah/ubah/hapus transaksi investasi (dalam satu transaksi DB, aset dikunci `FOR UPDATE`) menyusun daftar usulan lalu me-replay seluruhnya. Bila ada SELL di titik mana pun yang melebihi kepemilikan, koreksi ditolak **422** dan semuanya di-rollback. Contoh penyebab: menghapus atau mengurangi BUY lama, memajukan tanggal SELL, mengubah rasio split. Pesan menyebut tanggal, kuantitas dijual, dan kuantitas dimiliki; `details` berisi `{transactionId, date, held, requested}`.

Edit: tipe tidak bisa diubah. Header dan entry ledger ditulis ulang; `balance_checks` setelah tanggal terlama (lama/baru) menjadi `STALE`. Mengubah `withCashFlow` membuat atau meng-soft-delete ledger. Hapus: baris `investment_transactions` dihapus dulu (FK `Restrict`), lalu transaksi ledger di-soft-delete. Bila aset atau akunnya diarsipkan, tambah/ubah/hapus transaksi ditolak (buka arsipnya dulu).

## 6. Harga manual dan penyesuaian split

Harga dicatat per `(aset, tanggal)` (upsert; harga ≥ 0; bisa dihapus). `priceAt(t)`:

1. Ambil harga bertanggal **paling akhir** pada/sebelum `t` di antara harga manual dan harga BUY/SELL. Bila tanggalnya sama, harga manual yang dipakai. (Harga manual lama tidak mengalahkan pembelian/penjualan yang lebih baru.)
2. Harga itu **dibagi Π rasio split** dengan `priceDate < splitDate ≤ t` (harga sebelum split dikonversi ke satuan baru).

Respons menyertakan `priceSource` (`PRICE` atau `TRADE`, ditampilkan "dari transaksi") dan `priceDate`. Aset tanpa harga sama sekali tidak ikut nilai pasar dan ditandai belum berharga.

## 7. Kurs per user

`fx_rates` milik user (migrasi `20261214090000_fx_rates_per_user`): kurs manual satu user tidak memengaruhi user lain. `1 <currency> = rate × mata uang dasar user`; `quote_currency` = mata uang dasar user. Rate > 0, maksimal 10 desimal, `currency` ≠ mata uang dasar. Unik `(user_id, base, quote, as_of_date)`. Dikelola di `/investments/rates` dan `/api/v1/fx-rates`; semua pembaca kurs (dashboard, budget, utang, investasi) memakai `loadRates(userId, currencies, base)`.

Metrik per aset dalam mata uang aset; total portofolio dan dashboard dalam mata uang dasar dengan kurs **pada tanggal posisi**. Realized dan dividen dikonversi dengan kurs tanggal `asOf` (penyederhanaan; laba/rugi kurs terpisah di luar cakupan). Mata uang tanpa kurs dilaporkan di `missingRates` dan asetnya tidak ikut dihitung.

## 8. Metrik dan ROI

- `Nilai pasar = qty × harga terakhir`; `Unrealized = nilai pasar − cost`; `Avg cost = cost / qty` (kosong bila qty 0).
- `Total return = realized + unrealized + dividen bersih`.
- `ROI = total return / invested`, dengan `invested = Σ biaya beli (gross + fee + pajak)` semua BUY; kosong bila `invested = 0`. Rasio string 6 desimal; XIRR/TWR di luar cakupan.

## 9. Integrasi kekayaan, alokasi, dan riwayat

Rumus di [05-dashboard.md](05-dashboard.md). Ringkas:

- `Total aset += nilai pasar portofolio` (mata uang dasar); `Nilai investasi = kas akun Investasi + nilai pasar portofolio`; respons memuat `wealth.portfolioValue`.
- **Tidak dobel hitung**: BUY memindahkan kas RDN menjadi posisi senilai biaya beli, jadi net worth hanya berubah oleh selisih harga pasar dan fee.
- Hanya aset di akun dengan "Masuk perhitungan kekayaan bersih" yang dihitung (akun arsip tetap dihitung).
- Alokasi: slice per jenis akun (Investasi = kas RDN) + slice per kelas aset (`group: "account" | "asset"`).
- Riwayat net worth: tiap titik memakai kuantitas, harga (disesuaikan split), dan kurs pada tanggal titik itu.

## 10. API dan scope

GET dengan sesi atau token ber-scope `investments:read`; mutasi hanya dengan sesi (token → 401). Token tanpa scope → 403. Aset/harga/transaksi/kurs user lain → 404.

| Method | Path | Fungsi |
|---|---|---|
| GET, POST | `/api/v1/investments` | Portofolio (`?asOf=&includeArchived=`) / buat aset |
| GET, PATCH, DELETE | `/api/v1/investments/{id}` | Detail + transaksi + harga / ubah / hapus |
| POST, DELETE | `/api/v1/investments/{id}/archive` | Arsipkan / aktifkan |
| POST | `/api/v1/investments/{id}/transactions` | Catat BUY/SELL/DIVIDEND/SPLIT |
| PATCH, DELETE | `/api/v1/investments/{id}/transactions/{txId}` | Ganti penuh / hapus |
| PUT | `/api/v1/investments/{id}/prices` | Upsert harga `{date, price}` |
| DELETE | `/api/v1/investments/{id}/prices/{priceId}` | Hapus harga |
| GET, PUT | `/api/v1/fx-rates` | Daftar / upsert kurs `{currency, date, rate}` |
| DELETE | `/api/v1/fx-rates/{id}` | Hapus kurs |

## 11. Seed dev

`prisma/seed-investments.ts` (idempoten, dipanggil dari `seed.ts`): transfer BCA → RDN Saham (`seed:invest:transfer`); BBCA beli 2 lot, beli 3 lot, jual 1 lot, dividen; TLKM dengan split 1:5; reksa dana dengan unit pecahan; harga akhir bulan beberapa bulan terakhir. Tanggal relatif terhadap hari ini; aset yang sudah ada dilewati.
