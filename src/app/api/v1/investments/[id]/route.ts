import { noContent, ok, parseIdParam, parseJson, parseQuery, withApi } from "@/server/lib/api-handler";
import { portfolioQuery, updateInvestmentSchema } from "@/server/modules/investments/investments.schema";
import { deleteInvestment, getInvestment, updateInvestment } from "@/server/modules/investments/investments.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

/** Detail aset: posisi pada ?asOf= (default hari ini), transaksi, dan harga manual. */
export const GET = withApi<Params>(
  async ({ req, params, principal }) => {
    const { asOf } = parseQuery(req, portfolioQuery);
    return ok(await getInvestment(principal.userId, parseIdParam(params.id, "Aset investasi"), { asOf }));
  },
  { auth: "session-or-token", scopes: ["investments:read"] },
);

/** Akun dan satuan hanya bisa diubah sebelum ada transaksi. */
export const PATCH = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Aset investasi");
  const input = await parseJson(req, updateInvestmentSchema);
  return ok(await updateInvestment(principal.userId, id, input));
});

/** Hanya aset tanpa transaksi. */
export const DELETE = withApi<Params>(async ({ params, principal }) => {
  await deleteInvestment(principal.userId, parseIdParam(params.id, "Aset investasi"));
  return noContent();
});
