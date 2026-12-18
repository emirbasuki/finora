import "server-only";
import { z } from "zod";

/**
 * Variabel lingkungan sisi server, divalidasi sekali saat pertama dipakai.
 * Aplikasi gagal start dengan pesan jelas bila ada yang hilang/salah.
 * Daftar & penjelasan: .env.example
 */

/** Daftar dipisah koma: "a, b" → ["a", "b"]. */
const csvList = z.string().transform((v) =>
  v
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean),
);

/** Nilai contoh di .env.example; tidak boleh dipakai di production. */
const PLACEHOLDER_SECRET = "ganti-dengan-string-acak-minimal-32-karakter";

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    /** Kunci penandatangan sesi. Buat dengan: openssl rand -base64 32 */
    BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET minimal 32 karakter"),
    /** Alamat publik aplikasi, mis. http://localhost:3000 atau https://finora.example.com */
    BETTER_AUTH_URL: z.url({ protocol: /^https?$/ }),
    /**
     * Izinkan pendaftaran akun baru. Default: true di development/test, false di production,
     * sehingga lupa mengisi variabel ini tidak membuka pendaftaran untuk umum.
     */
    ALLOW_REGISTRATION: z.enum(["true", "false"]).optional(),
    /** Header IP klien yang ditimpa reverse proxy, dipisah koma. Default: x-forwarded-for. */
    AUTH_IP_HEADERS: csvList.default(["x-forwarded-for"]),
    /** IP/CIDR reverse proxy tepercaya, dipisah koma. Kosong = hanya XFF bernilai tunggal dipercaya. */
    AUTH_TRUSTED_PROXIES: csvList.default([]),
    /** Folder penyimpanan lampiran (struk). Relatif terhadap folder proyek. */
    STORAGE_DIR: z.string().trim().min(1).default("storage/uploads"),
    /** Rahasia pemanggil cron harian (Authorization: Bearer ...). Kosong = endpoint cron nonaktif (503). */
    CRON_SECRET: z.string().min(32, "CRON_SECRET minimal 32 karakter").optional(),
    /** Penyimpanan lampiran: local (disk), db (tabel attachment_blobs), atau r2 (Cloudflare R2). Di Vercel wajib db atau r2. */
    STORAGE_DRIVER: z.enum(["local", "db", "r2"]).default("local"),
    /** Kredensial & bucket R2 (wajib bila STORAGE_DRIVER=r2). Token hak minimum: Object Read & Write pada satu bucket. */
    R2_ACCOUNT_ID: z.string().regex(/^[0-9a-f]{32}$/i, "R2_ACCOUNT_ID harus 32 karakter hex").optional(),
    R2_ACCESS_KEY_ID: z.string().min(1).optional(),
    R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    R2_BUCKET: z.string().min(1).optional(),
    /** Override endpoint S3 R2 (opsional; default https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com). */
    R2_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
    /** Diisi otomatis oleh Vercel ("1"). */
    VERCEL: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    const add = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (v.STORAGE_DRIVER === "r2") {
      if (!v.R2_ACCOUNT_ID && !v.R2_ENDPOINT) add("R2_ACCOUNT_ID", "wajib diisi (atau R2_ENDPOINT) bila STORAGE_DRIVER=r2");
      if (!v.R2_ACCESS_KEY_ID) add("R2_ACCESS_KEY_ID", "wajib diisi bila STORAGE_DRIVER=r2");
      if (!v.R2_SECRET_ACCESS_KEY) add("R2_SECRET_ACCESS_KEY", "wajib diisi bila STORAGE_DRIVER=r2");
      if (!v.R2_BUCKET) add("R2_BUCKET", "wajib diisi bila STORAGE_DRIVER=r2");
    }
    if (v.NODE_ENV === "production" && v.VERCEL === "1") {
      if (v.STORAGE_DRIVER === "local") add("STORAGE_DRIVER", "harus db atau r2 di Vercel (disk serverless tidak permanen)");
      if (!v.CRON_SECRET) add("CRON_SECRET", "wajib diisi di production Vercel (cron harian)");
    }
    if (v.NODE_ENV === "production") {
      const u = URL.canParse(v.BETTER_AUTH_URL) ? new URL(v.BETTER_AUTH_URL) : null;
      const loopback = u && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
      if (u && u.protocol !== "https:" && !loopback) add("BETTER_AUTH_URL", "harus https di production (kecuali localhost/127.0.0.1)");
    }
    if (v.NODE_ENV === "production" && v.BETTER_AUTH_SECRET === PLACEHOLDER_SECRET) {
      ctx.addIssue({
        code: "custom",
        path: ["BETTER_AUTH_SECRET"],
        message: "masih memakai nilai contoh dari .env.example; buat yang baru dengan openssl rand -base64 32",
      });
    }
  })
  .transform(({ ALLOW_REGISTRATION, ...rest }) => ({
    ...rest,
    ALLOW_REGISTRATION: ALLOW_REGISTRATION ? ALLOW_REGISTRATION === "true" : rest.NODE_ENV !== "production",
  }));

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

export function env(): Env {
  if (!cached) {
    const parsed = envSchema.safeParse(process.env);
    if (!parsed.success) {
      const details = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
      throw new Error(`Konfigurasi environment tidak valid:\n${details}\nLihat .env.example.`);
    }
    cached = parsed.data;
  }
  return cached;
}
