import { ok, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { debtStatusSchema } from "@/server/modules/debts/debts.schema";
import { setDebtStatus } from "@/server/modules/debts/debts.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

/** WRITTEN_OFF (dihapusbukukan, dikeluarkan dari kekayaan) atau ACTIVE (buka kembali). */
export const PATCH = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Utang/piutang");
  const input = await parseJson(req, debtStatusSchema);
  return ok(await setDebtStatus(principal.userId, id, input));
});
