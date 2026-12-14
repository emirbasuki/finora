import "server-only";
import { timingSafeEqual } from "node:crypto";
import { env } from "@/server/env";
import { AppError } from "@/server/lib/errors";

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Memverifikasi pemanggil cron: header `Authorization: Bearer ${CRON_SECRET}`.
 * CRON_SECRET belum diset → 503 (endpoint nonaktif); header salah/hilang → 401.
 */
export function verifyCronRequest(req: Request): void {
  const secret = env().CRON_SECRET;
  if (!secret) throw new AppError("SERVICE_UNAVAILABLE", "Cron belum dikonfigurasi (CRON_SECRET kosong).");
  const match = /^Bearer\s+(\S+)$/i.exec((req.headers.get("authorization") ?? "").trim());
  if (!match?.[1] || !safeEqual(match[1], secret)) {
    throw new AppError("UNAUTHORIZED", "Kredensial cron tidak valid.");
  }
}
