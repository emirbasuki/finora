import { noContent, parseIdParam, withApi } from "@/server/lib/api-handler";
import { deleteFxRate } from "@/server/modules/fx/fx.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

export const DELETE = withApi<Params>(async ({ params, principal }) => {
  await deleteFxRate(principal.userId, parseIdParam(params.id, "Kurs"));
  return noContent();
});
