import { ok, withPublicApi } from "@/server/lib/api-handler";
import { verifyCronRequest } from "@/server/lib/cron-auth";
import { runDailyJobs } from "@/server/jobs/daily";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Job harian (Vercel Cron memanggil GET dengan Authorization: Bearer ${CRON_SECRET}).
 * Tanpa CRON_SECRET → 503; kredensial salah → 401.
 */
export const GET = withPublicApi(async ({ req }) => {
  verifyCronRequest(req);
  return ok(await runDailyJobs());
});
