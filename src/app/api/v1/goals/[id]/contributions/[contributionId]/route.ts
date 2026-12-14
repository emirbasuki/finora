import { ok, parseIdParam, withApi } from "@/server/lib/api-handler";
import { deleteContribution } from "@/server/modules/goals/goals.service";

export const dynamic = "force-dynamic";

type Params = { id: string; contributionId: string };

/** Hapus kontribusi (transfer terkait ikut dihapus). Mengembalikan tujuan terbaru. */
export const DELETE = withApi<Params>(async ({ params, principal }) =>
  ok(
    await deleteContribution(
      principal.userId,
      parseIdParam(params.id, "Tujuan tabungan"),
      parseIdParam(params.contributionId, "Kontribusi"),
    ),
  ),
);
