import { ok, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { replaceInstallmentsSchema } from "@/server/modules/debts/debts.schema";
import { replaceInstallments } from "@/server/modules/debts/debts.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

/** Ganti seluruh jadwal cicilan (FLAT atau MANUAL). Ditolak bila ada pembayaran yang tertaut ke cicilan. */
export const PUT = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Utang/piutang");
  const schedule = await parseJson(req, replaceInstallmentsSchema);
  return ok(await replaceInstallments(principal.userId, id, schedule));
});
