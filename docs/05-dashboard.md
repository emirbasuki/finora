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
| Total aset | Σ saldo akun yang positif |
| Total liabilitas | Σ (−saldo) akun yang negatif (kartu kredit, paylater, rekening/e-wallet minus) |
| Total tabungan | Σ saldo akun bertipe Tabungan |
| Nilai investasi | Σ saldo akun bertipe Investasi (kas di RDN). Nilai portofolio menyusul di Tahap 8 |

**Arus kas** dalam periode (semua akun, termasuk yang diarsipkan):

| Kartu | Rumus |
|---|---|
| Pemasukan | Σ entry transaksi INCOME (pembatalan pemasukan mengurangi) |
| Pengeluaran | −Σ entry transaksi EXPENSE (refund mengurangi; biaya transfer ikut) |
| Arus kas bersih | Pemasukan − pengeluaran |
| Saving rate | Arus kas bersih ÷ pemasukan; "–" bila pemasukan 0 |

Transfer antar akun sendiri dan penyesuaian (saldo awal, selisih rekonsiliasi) tidak pernah dihitung sebagai pemasukan/pengeluaran.

## Grafik

| Grafik | Isi |
|---|---|
| Pemasukan vs pengeluaran | Per hari (periode ≤ 31 hari), per minggu (≤ 92 hari), atau per bulan |
| Arus kas bulanan | Arus kas bersih 12 bulan yang berakhir di bulan akhir periode; merah = defisit |
| Pengeluaran per kategori | Subkategori digabung ke induk; 5 terbesar + "Lainnya" |
| Alokasi aset | Saldo positif per jenis akun |
| Riwayat net worth | Akhir tiap bulan (12 bulan), titik terakhir = `asOf`; bulan sebelum ada data tidak ditampilkan |
| Budget | Hadir di Tahap 7 |

Setiap grafik punya "Lihat sebagai tabel" berisi angka persisnya. Warna grafik memakai palet yang sudah divalidasi untuk buta warna; arti warna juga selalu ditulis (legenda, tooltip, tabel).

## Mata uang

Mata uang dasar dari profil (default IDR). Akun mata uang lain dikonversi dengan `fx_rates`: transaksi memakai kurs pada tanggal transaksinya, saldo memakai kurs pada tanggal posisi (kurs terakhir pada/sebelum tanggal itu; sebelum kurs pertama dipakai kurs paling awal). Karena semua angka arus kas berasal dari baris yang sama, total kartu, grafik, dan kategori selalu konsisten. Mata uang tanpa kurs sama sekali tidak dihitung dan dashboard menampilkan peringatan.

## API

`GET /api/v1/dashboard?period=...` dengan sesi atau token ber-scope `reports:read`. Mengembalikan semua angka di atas (uang sebagai string 4 desimal), dipakai juga untuk koneksi Excel (Tahap 9). Daftar `recent` (detail transaksi) hanya disertakan untuk sesi web atau token yang juga punya scope `transactions:read`.
