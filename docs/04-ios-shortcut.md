# Finora: Quick capture dari iPhone (Shortcut + Back Tap)

Tujuan: mencatat pengeluaran dalam ±5 detik. Ketuk dua kali bagian belakang iPhone, pilih akun & kategori, ketik nominal, selesai.

## 1. Syarat

- Finora bisa dijangkau dari iPhone:
  - **Sudah di-deploy** (Tahap 10, lihat [09-deploy.md](09-deploy.md)). Pakai alamat production `https://NAMA-PROYEK.vercel.app` sebagai `ALAMAT-FINORA` di semua URL di bawah. Token dibuat ulang di production (database production terpisah dari lokal). Setelah mengganti URL, **uji dengan Wi-Fi iPhone dimatikan** (data seluler), termasuk lewat Back Tap; request pertama setelah lama idle bisa lambat beberapa detik. Atau
  - **Satu Wi-Fi dengan laptop**: jalankan `pnpm dev`, lalu pakai alamat *Network* yang tampil di terminal (mis. `http://192.168.1.10:3000`). Hanya untuk mencoba; di luar rumah tidak bisa.
- Token API dari **Pengaturan → Token API** dengan hak akses:
  - `transactions:write` (wajib) untuk mencatat transaksi dan mengambil daftar akun/kategori
  - `reconciliation:write` (opsional) untuk shortcut cek saldo

Token hanya tampil sekali. Simpan di Shortcut, jangan dibagikan. Bila HP hilang, cabut token di Pengaturan.

## 2. Endpoint

Semua memakai header `Authorization: Bearer fin_xxxxx`.

| Method | Path | Fungsi |
|---|---|---|
| GET | `/api/v1/quick/options` | Nama akun & kategori untuk menu pilihan |
| POST | `/api/v1/quick/transactions` | Catat pemasukan/pengeluaran |
| POST | `/api/v1/quick/balance-check` | Cek saldo (rekonsiliasi) |

### POST /api/v1/quick/transactions

```json
{
  "type": "pengeluaran",
  "amount": "35.000",
  "account": "GoPay",
  "category": "Makanan & Minuman / Makan di Luar",
  "description": "Nasi padang",
  "idempotencyKey": "20261213-121530-a1b2"
}
```

| Field | Wajib | Keterangan |
|---|---|---|
| `type` | tidak | `pengeluaran`/`expense` (default) atau `pemasukan`/`income` |
| `amount` | ya | Angka (`35000`) atau teks format Indonesia (`"35.000"`, `"Rp 1.250.000,50"`) |
| `account` | ya | Nama akun (huruf besar/kecil bebas) |
| `category` | tidak | Nama kategori, atau `"Induk / Sub"` bila nama sub dipakai di beberapa induk. Kosong → "Pengeluaran Lainnya" / "Pemasukan Lainnya" |
| `description` | tidak | Default: nama kategori |
| `date` | tidak | `YYYY-MM-DD`, default hari ini (zona waktu profil) |
| `idempotencyKey` | tidak | 8–100 karakter `A-Z a-z 0-9 . _ : -`. Kirim ulang dengan key yang sama → tidak dobel |

Respons (`201`, atau `200` bila key sudah pernah dipakai):

```json
{ "data": { "message": "Tercatat: Nasi padang Rp 35.000 dari GoPay. Saldo GoPay: Rp 215.000.", "replayed": false, "accountBalance": "215000.0000", "possibleDuplicates": [] } }
```

`message` siap ditampilkan sebagai notifikasi. Bila ada transaksi mirip (akun & nominal sama, tanggal ±1 hari), pesan berisi peringatan "cek apakah dobel".

Error (mis. akun salah ketik) → `422` dengan `error.message` yang jelas dan `error.details.available` berisi nama yang valid.

### POST /api/v1/quick/balance-check

```json
{ "account": "BCA", "balance": "8.250.000", "adjust": false }
```

Kartu kredit: isi tagihan sebagai angka negatif (`"-1.250.000"`). `adjust: true` langsung mencatat selisih sebagai penyesuaian.

## 3. Membuat Shortcut "Catat Pengeluaran"

Di app **Shortcuts** → **+** → beri nama *Catat Pengeluaran*. Tambahkan aksi berikut berurutan:

1. **Text**: isi dengan token, mis. `fin_xxxxx`. Ubah nama variabelnya jadi *Token*.
2. **Get Contents of URL**
   - URL: `https://ALAMAT-FINORA/api/v1/quick/options`
   - Method: GET
   - Headers: `Authorization` = `Bearer ` + *Token*
3. **Get Dictionary Value**: key `data.accounts` dari *Contents of URL* → **Choose from List** (prompt "Akun"). Simpan sebagai *Akun*.
4. **Get Dictionary Value**: key `data.expenseCategories` dari hasil langkah 2 → **Choose from List** (prompt "Kategori"). Simpan sebagai *Kategori*.
5. **Ask for Input**: tipe *Number*, prompt "Nominal". Simpan sebagai *Nominal*.
6. **Ask for Input**: tipe *Text*, prompt "Keterangan (boleh kosong)". Simpan sebagai *Keterangan*.
7. **Format Date**: *Current Date*, format khusus `yyyyMMdd-HHmmss`. Simpan sebagai *Key*.
8. **Get Contents of URL**
   - URL: `https://ALAMAT-FINORA/api/v1/quick/transactions`
   - Method: POST
   - Headers: `Authorization` = `Bearer ` + *Token*
   - Request Body: JSON
     - `type` (Text) = `pengeluaran`
     - `amount` (Text) = *Nominal*
     - `account` (Text) = *Akun*
     - `category` (Text) = *Kategori*
     - `description` (Text) = *Keterangan*
     - `idempotencyKey` (Text) = *Key*
9. **Get Dictionary Value**: key `data.message` → **Show Notification**.
   Bila gagal, key `error.message` berisi penjelasannya.

Tips:
- Akun yang paling sering dipakai bisa langsung diisi (lewati langkah 3) agar lebih cepat.
- Duplikat shortcut ini menjadi *Catat Pemasukan* dengan `type` = `pemasukan` dan `data.incomeCategories`.

## 4. Pasang ke Back Tap

**Settings → Accessibility → Touch → Back Tap → Double Tap** → pilih shortcut *Catat Pengeluaran*.

Sekarang ketuk dua kali bagian belakang iPhone untuk mencatat.

## 5. Shortcut "Cek Saldo" (opsional, untuk rekonsiliasi rutin)

1. Langkah 1–3 seperti di atas (token + pilih akun).
2. **Ask for Input** (Number) "Saldo di aplikasi bank".
3. **Get Contents of URL** POST `/api/v1/quick/balance-check`, body JSON `account` = *Akun*, `balance` = input tadi.
4. **Show Notification** dengan `data.message`: "✅ cocok" atau "⚠️ selisih Rp…".

## 6. Keamanan

- Token Shortcut sebaiknya hanya punya scope yang diperlukan. Token tidak bisa membuat/mencabut token lain atau mengubah akun.
- Semua transaksi dari Shortcut ditandai sumber `SHORTCUT` (ikon ponsel di daftar transaksi) dan tercatat di audit log.
- Endpoint quick memakai validasi & aturan ledger yang sama dengan aplikasi web.
