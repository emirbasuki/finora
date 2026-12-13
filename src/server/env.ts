import "server-only";
import { z } from "zod";

/**
 * Variabel lingkungan sisi server, divalidasi sekali saat pertama dipakai.
 * Aplikasi gagal start dengan pesan jelas bila ada yang hilang/salah.
 * Daftar & penjelasan: .env.example
 */
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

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
