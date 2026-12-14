# Finora: Autentikasi & Token API

> Tahap 4. Dokumen ini menjelaskan cara login bekerja, cara API dilindungi, dan cara memakai token untuk iOS Shortcut / Excel.

## 1. Ringkasan

| Bagian | Implementasi |
|---|---|
| Library | Better Auth (`src/server/auth/auth.ts`), adapter Prisma |
| Login | Email + password (hash scrypt bawaan Better Auth), minimal 10 karakter |
| Sesi | Disimpan di tabel `auth_sessions`, cookie `finora.session_token` (HttpOnly, SameSite=Lax, Secure di HTTPS). Berlaku 30 hari, diperpanjang otomatis. Bisa dicabut kapan saja. |
| Rate limit | Disimpan di `auth_rate_limits`. Per IP: login 5×/menit, daftar 5×/jam, ganti password 5×/menit. Per email (tidak bergantung IP): 10 percobaan login / 15 menit, direset saat login berhasil (`login-throttle.ts`). |
| Registrasi | `ALLOW_REGISTRATION`. Bila tidak diisi: terbuka di development, **tertutup di production**. Untuk pemakaian pribadi: buka sementara, daftar sekali, lalu tutup lagi. Di Vercel: set `ALLOW_REGISTRATION=true`, daftar, ubah ke `false`, lalu **Redeploy** (env hanya berlaku pada deploy baru) dan pastikan `/register` menolak ([09-deploy.md](09-deploy.md#5-akun-pertama-dan-menutup-pendaftaran)). |
| Data awal user baru | Hook `user.create.after` → `initializeUserData()`: profil + 30 kategori bawaan. `requireUser()` memanggil ulang secara idempoten bila hook gagal. |
| Token API | Tabel `api_tokens` sendiri: hanya hash SHA-256 yang disimpan, ada scope, masa berlaku, dan pencabutan |

## 2. Lapisan perlindungan

1. **`src/proxy.ts`** (pengalihan cepat): request halaman tanpa cookie sesi dialihkan ke `/login?next=…`. Ini hanya untuk UX, bukan pemeriksaan keamanan.
2. **`requireUser()`** memvalidasi sesi ke database. Dipanggil di layout `(app)` **dan wajib di setiap page / loader data**, karena layout tidak dirender ulang saat navigasi client-side. Selalu pakai `user.id` dari hasilnya untuk query.
3. **API `/api/v1/*`** memakai `withApi()` yang **mewajibkan autentikasi secara default**. Endpoint publik harus memakai `withPublicApi()` secara eksplisit (saat ini hanya `/api/v1/health`).

```ts
// hanya sesi web (default)
export const GET = withApi(async ({ principal }) => ok(await list(principal.userId)));

// sesi web ATAU token API dengan scope tertentu
export const POST = withApi(handler, { auth: "session-or-token", scopes: ["transactions:write"] });
```

Setiap query data **wajib** difilter `principal.userId`. Data milik user lain diperlakukan sebagai tidak ada (404, bukan 403) agar keberadaannya tidak bocor.

**CSRF:** request berbasis cookie dengan metode POST/PUT/PATCH/DELETE ditolak (403) bila header `Origin` bukan origin aplikasi, `Sec-Fetch-Site` bernilai `cross-site`/`same-site`, atau kedua header itu tidak ada. Body juga wajib bertipe MIME tepat `application/json`. Request bertoken tidak memakai cookie sehingga tidak rentan CSRF.

**Open redirect:** parameter `?next=` divalidasi `safeNextPath()` (`src/lib/safe-redirect.ts`): hanya path internal.

## 3. Token API (iOS Shortcut, Excel)

Buat di **Pengaturan → Token API**. Token hanya ditampilkan **sekali**; yang disimpan hanya hash-nya.

| Scope | Untuk |
|---|---|
| `transactions:write` | Mencatat transaksi dari Shortcut (Tahap 5) |
| `transactions:read` | Membaca transaksi |
| `accounts:read` | Membaca akun & saldo (pilihan akun di Shortcut) |
| `reconciliation:write` | Mencatat cek saldo |
| `reports:read` | Analitik, unduhan laporan, dan dataset Excel Power Query (Tahap 9). Dataset `transactions` juga butuh `transactions:read` |
| `planning:read` | Membaca budget, tujuan, utang, transaksi berulang (Tahap 7) |
| `investments:read` | Membaca portofolio investasi, harga, dan kurs (Tahap 8); hanya GET, mutasi tetap lewat sesi |

Pemakaian:

```bash
curl -H "Authorization: Bearer fin_xxxxxxxx" http://localhost:3000/api/v1/me
```

Aturan:
- Token **tidak bisa** mengelola token atau mencabut sesi (endpoint itu hanya menerima sesi web).
- Token dicabut / kedaluwarsa / tidak dikenal → `401` dengan pesan yang sama.
- Scope kurang → `403` dengan `details.requiredScopes`.
- Maksimal 20 token aktif per user. `last_used_at` diperbarui paling sering sekali per menit.
- Pembuatan dan pencabutan token dicatat di `audit_logs`.

## 4. Endpoint

| Method | Path | Auth | Fungsi |
|---|---|---|---|
| * | `/api/auth/*` | – | Better Auth: `sign-up/email`, `sign-in/email`, `sign-out`, `change-password`, `revoke-other-sessions`, `get-session` |
| GET | `/api/v1/me` | sesi / token (scope apa pun) | Profil pemanggil + `authenticatedVia` |
| PATCH | `/api/v1/profile` | sesi | Ubah nama, target dana darurat, ambang peringatan budget |
| GET, POST | `/api/v1/tokens` | sesi | Daftar / buat token |
| DELETE | `/api/v1/tokens/{id}` | sesi | Cabut token |
| DELETE | `/api/v1/sessions/{id}` | sesi | Cabut sesi di perangkat lain |

## 5. Environment

| Variabel | Keterangan |
|---|---|
| `BETTER_AUTH_SECRET` | Minimal 32 karakter acak (`openssl rand -base64 32`). Mengganti nilai ini mengeluarkan semua sesi. |
| `BETTER_AUTH_URL` | Origin aplikasi, dipakai untuk cek CSRF dan cookie Secure. Harus sama persis dengan alamat yang dibuka di browser. Di production wajib `https` (kecuali localhost) dan hanya satu domain yang dipakai, mis. `https://nama-proyek.vercel.app`; domain deployment berhash atau `http://` akan gagal login. |
| `ALLOW_REGISTRATION` | `true` / `false` |
| `SEED_USER_PASSWORD` | Password user dev `dev@finora.local` untuk `pnpm db:seed` |
| `AUTH_TRUSTED_PROXIES` | Opsional. IP/CIDR reverse proxy, dipisah koma |
| `AUTH_IP_HEADERS` | Opsional. Header IP klien, default `x-forwarded-for` |

## 6. Deploy di balik reverse proxy (bukan Vercel)

Rate limit per IP dan kolom IP di daftar sesi membaca header `X-Forwarded-For`. Header ini bisa diisi bebas oleh klien, jadi:

- **Vercel:** tidak perlu apa-apa (Vercel menimpa header dengan satu IP).
- **nginx/Caddy:** timpa header, jangan menambah: `proxy_set_header X-Forwarded-For $remote_addr;`. Atau isi `AUTH_TRUSTED_PROXIES` dengan IP proxy.
- **`next start` langsung terbuka ke internet:** tidak disarankan; IP tidak bisa dipercaya. Batas per email tetap melindungi dari brute force.

## 7. Keputusan sadar

- Pendaftaran memberi tahu bila email sudah terdaftar (enumerasi email). Bisa diterima karena pendaftaran tertutup di production.
- Endpoint bawaan `/api/auth/update-user` dimatikan (`disabledPaths`); profil diubah lewat `PATCH /api/v1/profile` yang tervalidasi.
- Batas per email bisa dipakai orang lain untuk mengunci login pemilik akun selama ≤15 menit. Ini harga yang diterima untuk mencegah brute force password.
- Origin harus sama persis dengan `BETTER_AUTH_URL` (mis. `127.0.0.1` ≠ `localhost`).
