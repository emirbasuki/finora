import { ok, parseIdParam, withApi } from "@/server/lib/api-handler";
import { deleteDebtPayment } from "@/server/modules/debts/debts.service";

export const dynamic = "force-dynamic";

type Params = { id: string; paymentId: string };

/** Hapus pembayaran (transaksi terkait ikut dihapus). Mengembalikan utang terbaru. */
export const DELETE = withApi<Params>(async ({ params, principal }) =>
  ok(
    await deleteDebtPayment(
      principal.userId,
      parseIdParam(params.id, "Utang/piutang"),
      parseIdParam(params.paymentId, "Pembayaran"),
    ),
  ),
);
