import { created, ok, parseJson, withApi } from "@/server/lib/api-handler";
import { createGoalSchema } from "@/server/modules/goals/goals.schema";
import { createGoal, listGoals } from "@/server/modules/goals/goals.service";

export const dynamic = "force-dynamic";

export const GET = withApi(async ({ principal }) => ok({ items: await listGoals(principal.userId) }), {
  auth: "session-or-token",
  scopes: ["planning:read"],
});

export const POST = withApi(async ({ req, principal }) => {
  const input = await parseJson(req, createGoalSchema);
  return created(await createGoal(principal.userId, input));
});
