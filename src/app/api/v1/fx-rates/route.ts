import { ok, parseJson, withApi } from "@/server/lib/api-handler";
import { upsertFxRateSchema } from "@/server/modules/fx/fx.schema";
import { listFxRates, upsertFxRate } from "@/server/modules/fx/fx.service";

export const dynamic = "force-dynamic";

/** Kurs manual milik user: 1 {currency} = {rate} mata uang dasar. */
export const GET = withApi(async ({ principal }) => ok({ items: await listFxRates(principal.userId) }), {
  auth: "session-or-token",
  scopes: ["investments:read"],
});

/** Tambah/perbarui kurs {currency, date, rate}. Mata uang dasar ditolak. */
export const PUT = withApi(async ({ req, principal }) => {
  const input = await parseJson(req, upsertFxRateSchema);
  return ok(await upsertFxRate(principal.userId, input));
});
