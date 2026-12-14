import { ok, parseIdParam, withApi } from "@/server/lib/api-handler";
import { deleteAssetPrice } from "@/server/modules/investments/investments.service";

export const dynamic = "force-dynamic";

type Params = { id: string; priceId: string };

export const DELETE = withApi<Params>(async ({ params, principal }) =>
  ok(
    await deleteAssetPrice(
      principal.userId,
      parseIdParam(params.id, "Aset investasi"),
      parseIdParam(params.priceId, "Harga"),
    ),
  ),
);
