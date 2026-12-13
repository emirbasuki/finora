import "server-only";
import { createHash } from "node:crypto";
import { db } from "@/server/db";

/**
 * Batas percobaan login per EMAIL, melengkapi rate limit per IP dari Better Auth.
 * Tetap berlaku walaupun IP klien bisa dipalsukan atau tidak terbaca (mis. di balik
 * reverse proxy yang salah konfigurasi). Disimpan di tabel auth_rate_limits dengan
 * key berawalan "login-email|" + hash email, sehingga email tidak tersimpan polos.
 */
export const LOGIN_EMAIL_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_EMAIL_MAX_ATTEMPTS = 10;

function keyFor(email: string) {
  return `login-email|${createHash("sha256").update(email.trim().toLowerCase()).digest("hex")}`;
}

/** Mencatat satu percobaan. Mengembalikan false bila batas sudah tercapai. */
export async function consumeLoginAttempt(email: string, now = Date.now()): Promise<boolean> {
  const key = keyFor(email);
  const row = await db.authRateLimit.findUnique({ where: { key } });

  if (!row || now - Number(row.lastRequest) > LOGIN_EMAIL_WINDOW_MS) {
    await db.authRateLimit.upsert({
      where: { key },
      update: { count: 1, lastRequest: BigInt(now) },
      create: { key, count: 1, lastRequest: BigInt(now) },
    });
    return true;
  }
  if (row.count >= LOGIN_EMAIL_MAX_ATTEMPTS) return false;

  // Jendela dihitung dari percobaan pertama (lastRequest tidak digeser).
  await db.authRateLimit.update({ where: { key }, data: { count: { increment: 1 } } });
  return true;
}

/** Dipanggil setelah login berhasil: hitungan email itu dihapus. */
export async function resetLoginAttempts(email: string): Promise<void> {
  await db.authRateLimit.deleteMany({ where: { key: keyFor(email) } });
}
