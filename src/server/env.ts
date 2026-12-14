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
  })
  .superRefine((v, ctx) => {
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
