import { noContent, ok, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { updateTransactionSchema } from "@/server/modules/transactions/transactions.schema";
import {
  deleteTransaction,
  getTransaction,
  updateTransaction,
} from "@/server/modules/transactions/transactions.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

export const GET = withApi<Params>(
  async ({ params, principal }) => ok(await getTransaction(principal.userId, parseIdParam(params.id, "Transaksi"))),
  { auth: "session-or-token", scopes: ["transactions:read"] },
);

/** Ganti seluruh isi transaksi (type harus sama). */
export const PUT = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Transaksi");
  const input = await parseJson(req, updateTransactionSchema);
  return ok(await updateTransaction(principal.userId, id, input));
});

/** Soft delete; bisa dipulihkan lewat POST /restore. */
export const DELETE = withApi<Params>(async ({ params, principal }) => {
  await deleteTransaction(principal.userId, parseIdParam(params.id, "Transaksi"));
  return noContent();
});
