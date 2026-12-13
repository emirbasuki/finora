import { db } from "@/server/db";
import { ok, withPublicApi } from "@/server/lib/api-handler";
import { AppError } from "@/server/lib/errors";

export const dynamic = "force-dynamic";

/** Cek kesehatan untuk monitoring & deploy. Tidak membuka data apa pun. */
export const GET = withPublicApi(async () => {
  try {
    await db.$queryRaw`SELECT 1`;
  } catch (err) {
    // Dicatat sekali oleh withApi beserta error aslinya (cause).
    throw new AppError("SERVICE_UNAVAILABLE", "Database tidak dapat dijangkau.", { cause: err });
  }
  return ok({ status: "ok", time: new Date().toISOString() });
});
