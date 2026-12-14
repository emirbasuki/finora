import { created, ok, parseJson, parseQuery, withApi } from "@/server/lib/api-handler";
import { budgetQuerySchema, createBudgetSchema } from "@/server/modules/budgets/budgets.schema";
import { createBudget, listBudgetProgress } from "@/server/modules/budgets/budgets.service";

export const dynamic = "force-dynamic";

/** Progres semua budget pada periode yang memuat ?date= (default hari ini); ?archived=true menyertakan arsip. */
export const GET = withApi(
  async ({ req, principal }) => {
    const q = parseQuery(req, budgetQuerySchema);
    return ok({ items: await listBudgetProgress(principal.userId, { ref: q.date, includeArchived: q.archived }) });
  },
  { auth: "session-or-token", scopes: ["planning:read"] },
);

export const POST = withApi(async ({ req, principal }) => {
  const input = await parseJson(req, createBudgetSchema);
  return created(await createBudget(principal.userId, input));
});
