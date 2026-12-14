# Finora: Panduan deploy ke internet (Tahap 10)

Panduan langkah demi langkah untuk membuat Finora online agar bisa dipakai dari iPhone di jaringan seluler. Semua akun dibuat sendiri oleh Anda; jangan pernah membagikan password, token, atau isi secret ke siapa pun (termasuk ke asisten AI).

Mulai dari database kosong: data lokal (laptop) **tidak** dipindahkan. Anda mendaftar akun baru di production dan mencatat dari awal.

## 1. Gambaran dan biaya

```
iPhone / browser ──► Vercel (Next.js, region Singapura)
                        ├─► Neon (PostgreSQL 17, AWS Singapura)
                        └─► Cloudflare R2 (lampiran struk, bucket privat)

GitHub Actions (harian) ──► pg_dump Neon ──► enkripsi gpg ──► R2 (bucket backup)
GitHub Actions (mingguan) ─► unduh backup terbaru ─► pulihkan ke Postgres sementara ─► verifikasi
```

| Layanan | Fungsi | Paket |
|---|---|---|
| Vercel | Menjalankan aplikasi + cron harian | Hobby (gratis, **khusus non-komersial**; cukup untuk pemakaian pribadi) |
| Neon | Database PostgreSQL 17 | Free. Compute tidur saat tidak dipakai, request pertama setelah idle terasa lebih lambat beberapa detik |
| Cloudflare R2 | Lampiran struk + salinan backup | Free tier. Perlu kartu pembayaran untuk mengaktifkan R2, tetapi tidak ditagih selama di bawah kuota |
| GitHub | Repo + Actions (backup, CI) | Gratis |

Domain memakai subdomain gratis `https://NAMA-PROYEK.vercel.app`.

Siapkan: akun GitHub (repo Finora sudah ada di sana), email aktif, password manager untuk menyimpan semua secret di bawah.

Semua perintah di panduan ini ditulis untuk **PowerShell**.

## 2. Neon (database)

1. Daftar di https://neon.com lalu **Create project**.
2. Isi: nama `finora`, **Postgres version 17**, **Region: AWS Asia Pacific (Singapore)**.
3. Setelah jadi, buka **Connect** pada dashboard proyek. Anda butuh dua string koneksi untuk database `neondb` (nama bawaan):
   - **Pooled connection** (host mengandung `-pooler`): dipakai untuk `DATABASE_URL`.
   - **Direct connection** (host **tanpa** `-pooler`): dipakai untuk `DIRECT_URL` (migrasi saat build) dan `BACKUP_DATABASE_URL` (backup).
   Gunakan toggle **Connection pooling** untuk berpindah antara keduanya.
4. Salin string lengkap, bentuknya kira-kira `postgresql://USER:PASSWORD@ep-xxxx-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`.
   - Pertahankan `sslmode=require`.
   - Bila string memuat `&channel_binding=require` dan koneksi bermasalah, hapus bagian `channel_binding=require` tersebut (cukup `sslmode=require`).
5. Simpan kedua string di password manager. Jangan tempel di chat atau commit ke repo.

Catatan: Neon menyimpan riwayat perubahan (point-in-time restore) sekitar 6 jam pada paket gratis. Ini dipakai untuk kasus salah hapus (lihat bagian 9).

## 3. Cloudflare R2 (lampiran dan backup)

1. Daftar di https://dash.cloudflare.com, buka **Storage & databases → R2 object storage**, lalu aktifkan R2 (perlu kartu pembayaran; selama di bawah kuota gratis tidak ada tagihan).
2. Catat **Account ID** (tampil di halaman R2 / sidebar kanan). Bentuknya 32 karakter heksadesimal. Ini dipakai sebagai `R2_ACCOUNT_ID`.
3. Buat **dua bucket** (**Create bucket**), keduanya tetap **privat**:
   - `finora-attachments` (lampiran struk dari aplikasi)
   - `finora-backups` (salinan backup database)
   Lokasi: otomatis/Asia Pasifik. **Jangan** mengaktifkan *Public access*, *r2.dev subdomain*, maupun custom domain. Aplikasi mengakses file lewat kredensial, tidak lewat URL publik.
4. Lifecycle backup: buka bucket `finora-backups` → **Settings → Object lifecycle rules → Add rule**:
   - Prefix: `db/`
   - Aksi: **Delete uploaded objects** setelah **60 hari**.
   (Jangan pasang lifecycle pada `finora-attachments`.)
   Catatan: berkas `db/LATEST` ikut dihapus setelah 60 hari bila tidak diperbarui, tetapi backup harian selalu menimpanya, jadi aman.
5. Buat **dua API token** di **R2 → Manage R2 API Tokens → Create API token** (tipe *Account API token* atau *User API token*):

   | Token | Izin | Cakupan bucket | Dipakai oleh |
   |---|---|---|---|
   | `finora-vercel` | **Object Read & Write** | hanya `finora-attachments` | Vercel (aplikasi) |
   | `finora-github-backup` | **Object Read & Write** | hanya `finora-backups` | GitHub Actions (backup) |
   | `finora-github-restore` | **Object Read only** | hanya `finora-backups` | GitHub Actions (restore-test); baca-saja agar uji pemulihan tidak bisa menimpa/menghapus backup |

   Setelah **Create**, halaman menampilkan **Access Key ID** dan **Secret Access Key** **sekali saja**. Salin keduanya ke password manager. (Nilai *Token value* dan *Endpoint URL* tidak dibutuhkan; endpoint dibentuk otomatis dari Account ID.)
6. Opsional, bila ingin lampiran ikut disalin ke bucket backup: buat token ketiga `finora-github-attachments-read` dengan izin **Object Read only** pada `finora-attachments`. Lihat bagian 7.

## 4. Vercel (aplikasi)

### 4.1 Impor repo

1. Daftar di https://vercel.com dengan akun GitHub (pilih paket **Hobby**, penggunaan pribadi).
2. **Add New → Project**, pilih repo Finora, beri izin akses repo tersebut.
3. Framework terdeteksi **Next.js**. Biarkan Build Command kosong/bawaan: `vercel.json` sudah mengatur `pnpm run build:vercel` dan region `sin1` (Singapura).
4. Di **Settings → General → Node.js Version**, pilih **24.x** (sama dengan `engines` di `package.json` dan CI).
5. **Jangan klik Deploy dulu.** Isi environment variables lebih dulu (4.3). Bila terlanjur ter-deploy dan gagal karena env belum ada, itu wajar; deploy ulang setelah env lengkap.

### 4.2 Tentukan alamat

Nama proyek menentukan domain: proyek `finora-anda` menjadi `https://finora-anda.vercel.app`. Pastikan alamat final sudah Anda ketahui (lihat **Settings → Domains**), karena `BETTER_AUTH_URL` harus sama **persis** dengan alamat ini (huruf kecil, `https://`, tanpa garis miring di akhir). Jangan memakai domain deployment berakhiran hash (`finora-abc123-....vercel.app`).

### 4.3 Environment variables (scope Production saja)

Buka **Settings → Environment Variables**. Untuk setiap variabel, pilih environment **Production saja** (hilangkan centang Preview dan Development).

| Nama | Isi | Keterangan |
|---|---|---|
| `DATABASE_URL` | String Neon **pooled** | Dipakai aplikasi saat berjalan |
| `DIRECT_URL` | String Neon **direct** | Dipakai `prisma migrate deploy` saat build |
| `BETTER_AUTH_SECRET` | String acak ≥ 32 karakter | Kunci sesi. Buat sendiri (lihat di bawah) |
| `BETTER_AUTH_URL` | `https://finora-anda.vercel.app` | Harus sama persis dengan alamat yang dibuka di browser |
| `ALLOW_REGISTRATION` | `true` | Sementara, untuk daftar pertama; nanti diubah ke `false` (bagian 5) |
| `CRON_SECRET` | String acak ≥ 32 karakter | Pelindung endpoint cron. Tanpa ini aplikasi menolak start di Vercel |
| `STORAGE_DRIVER` | `r2` | Wajib `r2` di Vercel (disk serverless tidak permanen) |
| `R2_ACCOUNT_ID` | Account ID Cloudflare (32 hex) | Dari bagian 3 |
| `R2_ACCESS_KEY_ID` | Access Key ID token `finora-vercel` | |
| `R2_SECRET_ACCESS_KEY` | Secret Access Key token `finora-vercel` | |
| `R2_BUCKET` | `finora-attachments` | |
| `ENABLE_EXPERIMENTAL_COREPACK` | `1` | Agar Vercel memakai versi pnpm proyek |
| `LOG_LEVEL` | `info` | Opsional |

Jangan isi: `VERCEL` (otomatis), `R2_ENDPOINT` (opsional, kosongkan), `SEED_USER_PASSWORD`, `STORAGE_DIR`, `TEST_DATABASE_URL`.

Membuat secret acak (jalankan dua kali, satu untuk `BETTER_AUTH_SECRET` dan satu untuk `CRON_SECRET`; nilainya harus berbeda):

```powershell
# PowerShell, 48 byte acak dalam base64 (64 karakter)
$b = New-Object byte[] 48
[System.Security.Cryptography.RandomNumberGenerator]::Fill($b)
[Convert]::ToBase64String($b)
```

Atau dengan openssl (Git Bash/WSL): `openssl rand -base64 48`.

Salin hasilnya langsung ke Vercel dan password manager. Jangan dipakai ulang di tempat lain.

### 4.4 Matikan build Preview

Env hanya diisi untuk Production, jadi build Preview (branch/PR) akan gagal karena env kosong dan tidak berguna. Matikan:

- **Settings → Git → Ignored Build Step**, pilih **Don't build anything** untuk branch selain `main`, atau isi perintah `if [ "$VERCEL_ENV" != "production" ]; then exit 0; else exit 1; fi` (exit 0 = lewati build).
- Pastikan **Production Branch** = `main` (**Settings → Git**).

Migrasi database hanya dijalankan pada deploy Production; build Preview otomatis melewati migrasi.

### 4.5 Deploy pertama

1. Pastikan kode Tahap 10 sudah ada di branch `main` (merge PR `tahap-10/deploy` setelah CI hijau).
2. **Deployments → Redeploy** (atau push ke `main`). Build menjalankan `pnpm run build:vercel`: `prisma migrate deploy` ke Neon (lewat `DIRECT_URL`), lalu `next build`.
3. Tunggu status **Ready**. Buka log build bila gagal (lihat troubleshooting, bagian 11).
4. Cek kesehatan: buka `https://finora-anda.vercel.app/api/v1/health`. Harus mengembalikan respons sukses (HTTP 200). Request pertama setelah idle bisa lambat karena compute Neon baru bangun.

### 4.6 Aturan untuk perubahan database berikutnya

Migrasi dijalankan sebelum `next build`. Bila build gagal setelah migrasi berhasil, database sudah berskema baru sementara versi lama aplikasi tetap melayani. Karena itu setiap migrasi harus **kompatibel mundur**: tambah kolom/tabel dulu (opsional atau dengan default), deploy kode yang memakainya, baru hapus yang lama di rilis berikutnya.

## 5. Akun pertama dan menutup pendaftaran

1. Buka `https://finora-anda.vercel.app/register`, daftar dengan email dan password (≥ 10 karakter). Simpan password di password manager.
2. Login dan pastikan dashboard terbuka. Kategori bawaan terbentuk otomatis.
3. **Segera tutup pendaftaran** (selama terbuka, siapa pun yang tahu alamatnya bisa mendaftar; datanya memang terpisah, tetapi jangan biarkan terbuka): di Vercel ubah `ALLOW_REGISTRATION` menjadi `false` (Production), lalu **Deployments → ⋯ pada deployment terbaru → Redeploy** (variabel baru hanya berlaku pada deploy baru).
4. Verifikasi: buka `/register` (sebaiknya di jendela penyamaran) dan coba daftar dengan email lain. Pendaftaran harus **ditolak**. Bila masih berhasil, cek nilai variabel dan pastikan sudah Redeploy.

Catatan: bila `ALLOW_REGISTRATION` dihapus sama sekali, di production nilai bawaannya juga tertutup. Menuliskan `false` secara eksplisit lebih jelas.

## 6. Domain dan login

Cookie sesi dan pemeriksaan CSRF terikat ke `BETTER_AUTH_URL`. Konsekuensinya:

- Selalu buka aplikasi lewat **satu** alamat, yaitu persis `BETTER_AUTH_URL`.
- Alamat lain (domain deployment berhash, `www`, atau `http://`) akan menyebabkan login gagal atau ditolak sebagai permintaan lintas-situs.
- Bila nanti mengganti nama proyek/domain, ubah `BETTER_AUTH_URL` lalu Redeploy.

## 7. Cron harian

`vercel.json` mendaftarkan `GET /api/cron/daily` dengan jadwal `5 17 * * *` (UTC), yaitu sekitar 00:05 WIB. Tugasnya: membuat transaksi berulang dan notifikasi. Di paket Hobby cron hanya bisa berjalan **sekali sehari** dan waktu eksekusinya bisa meleset dalam rentang satu jam dari jadwal. Aplikasi juga menjalankan pekerjaan yang sama secara lazy saat halaman dibuka, sehingga keterlambatan tidak merusak data.

Vercel otomatis mengirim `Authorization: Bearer <CRON_SECRET>`, jadi `CRON_SECRET` wajib terisi.

Menjalankan manual dan cek log:

1. Vercel → proyek → **Settings → Cron Jobs** (atau tab **Cron Jobs**), lalu klik **Run** pada `/api/cron/daily`.
2. Lihat hasilnya di **Logs** (filter path `/api/cron/daily`): status 200 berarti sukses.
3. Status 503 berarti `CRON_SECRET` kosong; 401 berarti kredensial tidak cocok (lihat bagian 11).

## 8. GitHub: secrets untuk backup

Backup memakai dua workflow di repo: `.github/workflows/backup.yml` (harian, 01:30 WIB) dan `.github/workflows/restore-test.yml` (mingguan, Senin 03:00 WIB). Backup berupa `pg_dump` yang dienkripsi gpg (AES256) lalu diunggah ke bucket `finora-backups` di bawah `db/`.

### 8.1 Isi secrets

Di GitHub: repo → **Settings → Secrets and variables → Actions → New repository secret**. Tambahkan:

| Secret | Isi | Dipakai oleh |
|---|---|---|
| `BACKUP_DATABASE_URL` | String Neon **direct** (tanpa `-pooler`) | backup |
| `BACKUP_PASSPHRASE` | Passphrase enkripsi buatan Anda (panjang, acak) | backup dan restore-test |
| `R2_ACCOUNT_ID` | Account ID Cloudflare | backup dan restore-test |
| `R2_BACKUP_BUCKET` | `finora-backups` | backup dan restore-test |
| `R2_BACKUP_ACCESS_KEY_ID` | Access Key ID token `finora-github-backup` | backup |
| `R2_BACKUP_SECRET_ACCESS_KEY` | Secret Access Key token `finora-github-backup` | backup |
| `R2_RESTORE_ACCESS_KEY_ID` | Access Key ID token `finora-github-restore` (baca-saja) | restore-test |
| `R2_RESTORE_SECRET_ACCESS_KEY` | Secret Access Key token `finora-github-restore` | restore-test |

Opsional, hanya bila ingin lampiran ikut disalin ke `finora-backups/attachments/` (tambah-saja, berkas yang dihapus di sumber tetap tersimpan). Biarkan kosong/tidak dibuat bila tidak dipakai:

| Secret | Isi |
|---|---|
| `R2_ATTACHMENTS_BUCKET` | `finora-attachments` |
| `R2_ATTACHMENTS_ACCESS_KEY_ID` | Access Key ID token baca-saja (bagian 3 langkah 6) |
| `R2_ATTACHMENTS_SECRET_ACCESS_KEY` | Secret Access Key token baca-saja |

Buat passphrase dengan PowerShell:

```powershell
$b = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Fill($b)
[Convert]::ToBase64String($b)
```

**Simpan passphrase di password manager.** Tanpa passphrase, backup tidak bisa dibuka sama sekali, dan tidak ada cara memulihkannya.

### 8.2 Jalankan backup dan restore-test pertama

Syarat: sudah ada setidaknya satu pengguna di database production (bagian 5). Pemeriksaan restore menolak backup dari database tanpa pengguna (`users` harus ≥ 1), jadi restore-test pertama akan gagal bila Anda menjalankannya sebelum mendaftar.

1. GitHub → **Actions** → **Backup database** → **Run workflow** → pilih `main` → **Run workflow**.
2. Tunggu hijau. Di R2, bucket `finora-backups` kini berisi `db/finora-<waktu>.dump.gpg` dan `db/LATEST`.
3. **Actions → Uji restore backup → Run workflow**. Workflow mengunduh backup terbaru, mendekripsi, memulihkan ke Postgres sementara, lalu memeriksa jumlah migrasi, trigger ledger, `users ≥ 1`, dan invariant ledger semua transaksi. Log hanya menampilkan jumlah baris per tabel, bukan data pribadi.
4. Bila hijau (`verify-restore: OK`), backup terbukti bisa dipulihkan. Kriteria Tahap 10 "backup teruji dipulihkan" terpenuhi.

Bila workflow gagal, GitHub mengirim email notifikasi. Jangan abaikan; cek log langkah yang merah.

### 8.3 Pantau workflow terjadwal

- Workflow terjadwal hanya berjalan dari branch `main`, jadi baru aktif setelah PR Tahap 10 di-merge.
- GitHub menonaktifkan workflow terjadwal di repo publik setelah 60 hari tanpa aktivitas repo. Cek tab **Actions** sebulan sekali (atau setelah lama tidak commit) dan aktifkan lagi bila ada tanda nonaktif. Email kegagalan dari GitHub Actions juga dikirim ke akun Anda.
- Di R2, tanggal objek `db/LATEST` harus selalu kemarin atau hari ini.

## 9. Pemulihan darurat

### 9.1 Salah hapus data (kurang dari 6 jam)

Gunakan fitur restore Neon (point-in-time):

1. Neon dashboard → proyek → **Backup & Restore** (atau **Restore**).
2. Pilih waktu sebelum kesalahan terjadi. **Pulihkan ke branch baru** (jangan menimpa branch utama) lebih aman: Anda bisa memeriksa isinya dulu.
3. Bila isi benar, arahkan aplikasi ke branch itu (ganti `DATABASE_URL` dan `DIRECT_URL` di Vercel dengan string branch baru), atau restore branch utama ke waktu tersebut. Setelah itu **Redeploy**.

Setelah lewat sekitar 6 jam, gunakan backup harian (9.2).

### 9.2 Database rusak/hilang: pulihkan dari backup R2

Butuh di laptop: Docker Desktop, Git Bash (bawaan Git for Windows; `gpg` sudah ikut di dalamnya), AWS CLI v2, dan repo Finora. Pasang AWS CLI sekali dengan:

```powershell
winget install --id Amazon.AWSCLI -e
```

Tutup lalu buka lagi terminal, kemudian cek `aws --version` dan, di Git Bash, `gpg --version`. Jalankan `restore.sh` dari Git Bash, bukan PowerShell.

1. Buat database tujuan **kosong**: di Neon buat **branch baru** atau proyek baru (Postgres 17) dan salin string **direct**-nya. Jangan memakai database yang sudah berisi skema Finora (skrip menolaknya).
2. Di Git Bash pada folder repo, isi variabel lalu jalankan skrip. Untuk melihat daftar backup: bucket `finora-backups` di dashboard R2, folder `db/`. Gunakan `latest` untuk yang terbaru.

```bash
export BACKUP_PASSPHRASE='passphrase-dari-password-manager'
export R2_BACKUP_BUCKET='finora-backups'
export R2_ENDPOINT='https://ACCOUNT_ID.r2.cloudflarestorage.com'
export AWS_ACCESS_KEY_ID='access-key-id-token-github-backup'
export AWS_SECRET_ACCESS_KEY='secret-access-key-token-github-backup'
bash scripts/backup/restore.sh latest 'postgresql://USER:PASSWORD@HOST-DIRECT/neondb?sslmode=require'
```

   Ganti `latest` dengan `db/finora-20261214T183000Z.dump.gpg` untuk memilih backup tertentu. Skrip mengunduh, mendekripsi, memulihkan, lalu menjalankan verifikasi; harus berakhir dengan `restore selesai dan lolos verifikasi`.
   Untuk uji ke Postgres Docker lokal (port 5433) di Windows: set `PG_DOCKER_ARGS=""` dan pakai host `host.docker.internal:5433` pada URL tujuan.
3. Di Vercel, ganti `DATABASE_URL` (pooled) dan `DIRECT_URL` (direct) ke database hasil restore, lalu **Redeploy**.
4. Perbarui juga secret GitHub `BACKUP_DATABASE_URL` ke string direct yang baru.
5. Buka aplikasi, login, dan cek data. Lampiran tetap ada di bucket `finora-attachments` (tidak ikut berubah saat database dipulihkan).

Jangan menempelkan string koneksi atau passphrase ke riwayat yang dibagikan; hapus riwayat terminal bila perlu.

## 10. iPhone

### 10.1 Pasang di layar utama

1. Buka `https://finora-anda.vercel.app` di **Safari**, login.
2. Tombol **Bagikan** → **Add to Home Screen** → **Add**. Ikon Finora muncul di layar utama.

### 10.2 Shortcut dan Back Tap

Token lama (dari mode lokal) tidak berlaku di production karena database baru.

1. Di Finora production: **Pengaturan → Token API → buat token baru** dengan scope `transactions:write` (dan `reconciliation:write` bila memakai Shortcut cek saldo). Salin token (hanya tampil sekali).
2. Di app **Shortcuts**, buka Shortcut *Catat Pengeluaran*: ganti token dengan yang baru dan ganti semua URL `https://ALAMAT-FINORA/...` menjadi `https://finora-anda.vercel.app/...` (langkah lengkap di [04-ios-shortcut.md](04-ios-shortcut.md)).
3. Pastikan **Back Tap** masih menunjuk ke Shortcut tersebut (**Settings → Accessibility → Touch → Back Tap**).
4. **Uji di jaringan seluler**: matikan Wi-Fi iPhone (hanya data seluler), jalankan Shortcut dari aplikasi Shortcuts, lalu coba juga lewat **Back Tap** dengan ketukan dua kali. Notifikasi harus menampilkan "Tercatat: ..." dan transaksi muncul di web. Kali pertama setelah lama tidak dipakai bisa lambat beberapa detik (database bangun dari idle).

Bila berhasil, kriteria Tahap 10 "Shortcut jalan di jaringan seluler" terpenuhi.

## 11. Smoke test dan troubleshooting

### 11.1 Smoke test dari laptop

Smoke test hanya membaca (tanpa login, tanpa menulis data): cek health, pengalihan ke login, API menolak tanpa kredensial, header keamanan, manifest, dan cron tanpa kredensial. Dari folder repo di PowerShell:

```powershell
$env:E2E_BASE_URL = "https://finora-anda.vercel.app"
pnpm e2e:smoke
Remove-Item Env:E2E_BASE_URL
```

Bila browser unduhan Playwright diblokir kebijakan Windows, pakai Chrome yang terpasang:

```powershell
$env:E2E_BROWSER_CHANNEL = "chrome"
$env:E2E_BASE_URL = "https://finora-anda.vercel.app"
pnpm e2e:smoke
Remove-Item Env:E2E_BROWSER_CHANNEL, Env:E2E_BASE_URL
```

Bila `pnpm` tidak dikenali, awali dengan `corepack`: `corepack pnpm e2e:smoke`. Untuk pertama kali pasang browser: `pnpm exec playwright install chromium`.

### 11.2 Troubleshooting

| Gejala | Penyebab umum | Solusi |
|---|---|---|
| Unggah lampiran gagal dengan 413 | Batas lampiran 4 MB (fungsi Vercel maks 4,5 MB per request) | Kecilkan/kompres foto di bawah 4 MB |
| Login gagal / "invalid origin" / langsung kembali ke halaman login | Membuka domain yang berbeda dari `BETTER_AUTH_URL` (domain berhash, `http://`, `www`) | Buka lewat alamat persis `BETTER_AUTH_URL`; periksa ejaan, `https://`, tanpa `/` di akhir; perbaiki lalu Redeploy |
| Daftar akun ditolak padahal belum punya akun | `ALLOW_REGISTRATION` sudah `false` | Set `true` sementara, Redeploy, daftar, lalu kembalikan ke `false` dan Redeploy |
| Cron 503 | `CRON_SECRET` kosong di Production | Isi `CRON_SECRET` (≥ 32 karakter), Redeploy, lalu **Run** ulang |
| Cron 401 saat dipanggil manual lewat browser/curl | Tidak mengirim `Authorization: Bearer <CRON_SECRET>` | Gunakan tombol **Run** di dashboard Vercel |
| Build gagal dengan pesan env tidak valid | Variabel Production belum lengkap atau salah format (mis. `STORAGE_DRIVER` bukan `r2`, `CRON_SECRET` < 32 karakter, `BETTER_AUTH_URL` bukan https, `R2_ACCOUNT_ID` bukan 32 hex) | Baca nama variabel di log build, perbaiki di **Settings → Environment Variables** (scope Production), Redeploy |
| Build gagal di langkah `prisma migrate deploy` | `DIRECT_URL` kosong/salah, atau memakai string pooled | Isi `DIRECT_URL` dengan string direct (tanpa `-pooler`) |
| Build Preview gagal | Env hanya ada di Production | Matikan build Preview (bagian 4.4) |
| Error koneksi database (timeout, `P1001`, `SSL`/`channel_binding`) | Compute Neon baru bangun, string salah, atau `sslmode` hilang | Coba ulang beberapa detik kemudian; pastikan `sslmode=require`; hapus `channel_binding=require`; pastikan `DATABASE_URL` memakai host `-pooler` |
| Lampiran gagal unggah/lihat (error penyimpanan) | Kredensial R2 salah, token tidak punya akses ke `finora-attachments`, atau `R2_BUCKET`/`R2_ACCOUNT_ID` keliru | Periksa 4 variabel R2 dan izin token; buat token baru bila perlu |
| Backup gagal di GitHub Actions | Secret kosong/salah, atau `BACKUP_DATABASE_URL` memakai string pooled | Periksa tabel secret di bagian 8.1; gunakan string direct |
| Restore-test gagal "tabel users kosong" | Backup diambil sebelum ada akun | Daftar akun (bagian 5), jalankan backup lagi, lalu restore-test |

Log aplikasi: Vercel → proyek → **Logs**. Log tidak memuat password atau token.
