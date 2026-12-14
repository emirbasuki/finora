# Finora: Dashboard (Tahap 6)

Semua angka dihitung langsung dari ledger (tabel `transaction_entries` + `transactions` yang belum dihapus). Tidak ada angka dashboard yang disimpan. Rumus dasar ada di [01-arsitektur.md §6](01-arsitektur.md#6-rumus-perhitungan-inti).

## Filter periode

`?period=today|this_week|this_month|this_year|custom&from=YYYY-MM-DD&to=YYYY-MM-DD`

- Default: `this_month`. Minggu dimulai Senin. Zona waktu Asia/Jakarta.
- `custom`: wajib `from ≤ to`, maksimal 10 tahun.
- Periode pembanding (untuk "naik/turun"): preset → periode sebelumnya (mis. bulan lalu); custom → rentang sepanjang yang sama tepat sebelum `from`. Bila periode ini masih berjalan, pembanding dipotong ke jumlah hari yang sama (per 13 Des: 1–13 Des vs 1–13 Nov), agar awal bulan tidak selalu terlihat "turun".
- Filter tidak valid di URL tidak membuat halaman error: kembali ke bulan ini dengan pesan.

## Kartu metrik

**Kekayaan**, per `asOf` = akhir periode (maksimal hari ini; transaksi bertanggal depan tidak dihitung). Semua akun dengan "Masuk perhitungan kekayaan bersih", termasuk yang sudah diarsipkan: saldo lamanya tetap bagian dari kekayaan di masa lalu, dan akun arsip yang bersaldo 0 tidak mengubah angka hari ini. (Ringkasan di halaman Akun hanya menjumlah akun yang tampil, jadi bisa berbeda bila ada akun arsip yang masih bersaldo atau akun mata uang asing.)

| Kartu | Rumus |
|---|---|
| Net worth | Total aset − total liabilitas |
| Total aset | Σ saldo akun yang positif + nilai pasar portofolio + Σ sisa piutang |
| Total liabilitas | Σ (−saldo) akun yang negatif (kartu kredit, paylater, rekening/e-wallet minus) + Σ sisa utang |
| Total tabungan | Σ saldo akun bertipe Tabungan |
| Nilai investasi | Σ saldo akun bertipe Investasi (kas di RDN) + nilai pasar portofolio |

**Arus kas** dalam periode (semua akun, termasuk yang diarsipkan):

| Kartu | Rumus |
|---|---|
| Pemasukan | Σ entry transaksi INCOME (pembatalan pemasukan mengurangi) |
| Pengeluaran | −Σ entry transaksi EXPENSE (refund mengurangi; biaya transfer ikut) |
| Arus kas bersih | Pemasukan − pengeluaran |
| Saving rate | Arus kas bersih ÷ pemasukan; "–" bila pemasukan 0 |

**Utang & piutang (Tahap 7).** Sisa utang/piutang = `pokok − Σ pokok pembayaran` pada tanggal posisi (0 sebelum `start_date`), dikonversi dengan kurs pada tanggal itu; utang berstatus dihapusbukukan (`WRITTEN_OFF`) dikeluarkan, termasuk dari seluruh titik riwayat. Tidak terhitung dobel: pencairan menambah saldo akun **dan** sisa utang, jadi net worth tidak berubah; utang tanpa pencairan menurunkan net worth sebesar pokok. Respons memuat `wealth.debtPayable` dan `wealth.debtReceivable` (sudah termasuk dalam total liabilitas/aset). Pembayaran pokok bukan pengeluaran (hanya bunga yang masuk arus kas). Piutang tidak masuk grafik alokasi aset. Rumus dan aturan pencatatan: [06-perencanaan.md](06-perencanaan.md#3-utang--piutang).

**Portofolio investasi (Tahap 8).** Nilai pasar = Σ kuantitas × harga terakhir (disesuaikan split) × kurs pada tanggal posisi, hanya untuk aset di akun yang masuk kekayaan bersih (akun arsip tetap dihitung). Tidak dobel: BUY memindahkan kas RDN menjadi posisi senilai biaya beli, sehingga net worth hanya berubah oleh selisih harga pasar dan fee (fee jadi biaya beli, bukan pengeluaran). Respons memuat `wealth.portfolioValue` (sudah termasuk di `totalAssets` dan `investmentValue`). Arus kas tidak berubah: BUY/SELL tidak dihitung, dividen = pemasukan. Rumus lengkap: [07-investasi.md](07-investasi.md).

Transfer antar akun sendiri dan penyesuaian (saldo awal, selisih rekonsiliasi) tidak pernah dihitung sebagai pemasukan/pengeluaran.

## Grafik

| Grafik | Isi |
|---|---|
| Pemasukan vs pengeluaran | Per hari (periode ≤ 31 hari), per minggu (≤ 92 hari), atau per bulan |
| Arus kas bulanan | Arus kas bersih 12 bulan yang berakhir di bulan akhir periode; merah = defisit |
| Pengeluaran per kategori | Subkategori digabung ke induk; 5 terbesar + "Lainnya" |
| Alokasi aset | Saldo positif per jenis akun (`group: "account"`; Investasi = kas RDN) + nilai pasar portofolio per kelas aset (`group: "asset"`); porsi terhadap jumlah keduanya |
| Riwayat net worth | Akhir tiap bulan (12 bulan; rentang 1/3/5/10 tahun ada di halaman Analitik, dihitung oleh kode yang sama: [08-analitik.md](08-analitik.md#5-riwayat-net-worth)), titik terakhir = `asOf`, sudah termasuk sisa utang/piutang dan nilai pasar portofolio pada tiap titik (kuantitas, harga, dan kurs per tanggal titik); bulan sebelum ada data tidak ditampilkan |

## Kartu Budget

Menampilkan hingga 4 budget (tidak diarsipkan) yang periodenya **sedang berjalan** (fase Berjalan), diurutkan dari rasio terpakai tertinggi: nama, bar progres dengan teks persen dan status (Aman / Hampir habis / Terlampaui), serta terpakai dari batas. Kartu bertaut ke `/budgets`; bila belum ada budget berjalan tampil ajakan "Buat budget". Rumus: [06-perencanaan.md](06-perencanaan.md#1-budget). Kartu ini tidak termasuk di respons API dashboard (gunakan `GET /api/v1/budgets` dengan scope `planning:read`).

Setiap grafik punya "Lihat sebagai tabel" berisi angka persisnya. Warna grafik memakai palet yang sudah divalidasi untuk buta warna; arti warna juga selalu ditulis (legenda, tooltip, tabel).

## Mata uang

Mata uang dasar dari profil (default IDR). Akun mata uang lain dikonversi dengan `fx_rates`: transaksi memakai kurs pada tanggal transaksinya, saldo memakai kurs pada tanggal posisi (kurs terakhir pada/sebelum tanggal itu; sebelum kurs pertama dipakai kurs paling awal). Karena semua angka arus kas berasal dari baris yang sama, total kartu, grafik, dan kategori selalu konsisten. Mata uang tanpa kurs sama sekali (termasuk mata uang aset investasi) tidak dihitung dan dashboard menampilkan peringatan yang bertaut ke `/investments/rates`. Kurs dikelola per user.

## API

`GET /api/v1/dashboard?period=...` dengan sesi atau token ber-scope `reports:read`. Mengembalikan semua angka di atas (uang sebagai string 4 desimal), dipakai juga untuk koneksi Excel (Tahap 9). Daftar `recent` (detail transaksi) hanya disertakan untuk sesi web atau token yang juga punya scope `transactions:read`.
