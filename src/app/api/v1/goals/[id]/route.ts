import { noContent, ok, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { updateGoalSchema } from "@/server/modules/goals/goals.schema";
import { deleteGoal, getGoal, updateGoal } from "@/server/modules/goals/goals.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

export const GET = withApi<Params>(
  async ({ params, principal }) => ok(await getGoal(principal.userId, parseIdParam(params.id, "Tujuan tabungan"))),
  { auth: "session-or-token", scopes: ["planning:read"] },
);

/** Ubah sebagian isi; status hanya ACTIVE/CANCELLED (ACHIEVED otomatis). */
export const PATCH = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Tujuan tabungan");
  const input = await parseJson(req, updateGoalSchema);
  return ok(await updateGoal(principal.userId, id, input));
});

/** Transfer yang pernah dibuat dari tujuan ini tetap ada di buku besar. */
export const DELETE = withApi<Params>(async ({ params, principal }) => {
  await deleteGoal(principal.userId, parseIdParam(params.id, "Tujuan tabungan"));
  return noContent();
});
