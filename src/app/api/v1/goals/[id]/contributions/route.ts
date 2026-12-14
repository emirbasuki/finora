import { created, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { contributionSchema } from "@/server/modules/goals/goals.schema";
import { addContribution } from "@/server/modules/goals/goals.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

/** Setoran/penarikan; withTransfer + counterAccountId juga membuat transfer antar akun. Mengembalikan tujuan terbaru. */
export const POST = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Tujuan tabungan");
  const input = await parseJson(req, contributionSchema);
  return created(await addContribution(principal.userId, id, input));
});
