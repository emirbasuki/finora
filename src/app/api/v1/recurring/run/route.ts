import { ok, withApi } from "@/server/lib/api-handler";
import { runRecurringForUser } from "@/server/modules/recurring/recurring.service";

export const dynamic = "force-dynamic";

/** "Jalankan sekarang": buat semua kejadian yang sudah jatuh tempo (idempoten). */
export const POST = withApi(async ({ principal }) => ok(await runRecurringForUser(principal.userId)));
