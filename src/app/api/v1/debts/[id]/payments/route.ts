import { created, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { debtPaymentSchema } from "@/server/modules/debts/debts.schema";
import { addDebtPayment } from "@/server/modules/debts/debts.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

/** Catat pembayaran (pokok dan/atau bunga). Mengembalikan utang terbaru. */
export const POST = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Utang/piutang");
  const input = await parseJson(req, debtPaymentSchema);
  return created(await addDebtPayment(principal.userId, id, input));
});
