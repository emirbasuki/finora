import { ok, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { investmentTxSchema } from "@/server/modules/investments/investments.schema";
import { deleteInvestmentTransaction, updateInvestmentTransaction } from "@/server/modules/investments/investments.service";

export const dynamic = "force-dynamic";

type Params = { id: string; txId: string };

/** Ganti seluruh isi transaksi (tipe tidak bisa diubah). */
export const PATCH = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Aset investasi");
  const txId = parseIdParam(params.txId, "Transaksi investasi");
  const input = await parseJson(req, investmentTxSchema);
  return ok(await updateInvestmentTransaction(principal.userId, id, txId, input));
});

/** Ditolak (422) bila riwayat sesudahnya menjadi tidak konsisten (penjualan melebihi kepemilikan). */
export const DELETE = withApi<Params>(async ({ params, principal }) => {
  const id = parseIdParam(params.id, "Aset investasi");
  const txId = parseIdParam(params.txId, "Transaksi investasi");
  return ok(await deleteInvestmentTransaction(principal.userId, id, txId));
});
