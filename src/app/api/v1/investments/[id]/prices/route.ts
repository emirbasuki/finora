import { ok, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { priceSchema } from "@/server/modules/investments/investments.schema";
import { upsertAssetPrice } from "@/server/modules/investments/investments.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

/** Simpan harga manual {date, price}; menimpa harga pada tanggal yang sama. */
export const PUT = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Aset investasi");
  const input = await parseJson(req, priceSchema);
  return ok(await upsertAssetPrice(principal.userId, id, input));
});
