import { noContent, ok, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { updateDebtSchema } from "@/server/modules/debts/debts.schema";
import { deleteDebt, getDebt, updateDebt } from "@/server/modules/debts/debts.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

export const GET = withApi<Params>(
  async ({ params, principal }) => ok(await getDebt(principal.userId, parseIdParam(params.id, "Utang/piutang"))),
  { auth: "session-or-token", scopes: ["planning:read"] },
);

/** Pokok, tanggal mulai, dan akun pencairan hanya bisa diubah sebelum ada pembayaran. */
export const PATCH = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Utang/piutang");
  const input = await parseJson(req, updateDebtSchema);
  return ok(await updateDebt(principal.userId, id, input));
});

/** Hanya bila belum ada pembayaran; transaksi pencairan ikut dihapus. */
export const DELETE = withApi<Params>(async ({ params, principal }) => {
  await deleteDebt(principal.userId, parseIdParam(params.id, "Utang/piutang"));
  return noContent();
});
