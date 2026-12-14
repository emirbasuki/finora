import { created, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { investmentTxSchema } from "@/server/modules/investments/investments.schema";
import { addInvestmentTransaction } from "@/server/modules/investments/investments.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

/** Catat BUY | SELL | DIVIDEND | SPLIT. Mengembalikan detail aset terbaru. */
export const POST = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Aset investasi");
  const input = await parseJson(req, investmentTxSchema);
  return created(await addInvestmentTransaction(principal.userId, id, input));
});
