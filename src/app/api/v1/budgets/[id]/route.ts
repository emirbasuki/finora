import { noContent, ok, parseIdParam, parseJson, parseQuery, withApi } from "@/server/lib/api-handler";
import { budgetQuerySchema, updateBudgetSchema } from "@/server/modules/budgets/budgets.schema";
import { deleteBudget, getBudgetProgress, updateBudget } from "@/server/modules/budgets/budgets.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

export const GET = withApi<Params>(
  async ({ req, params, principal }) => {
    const q = parseQuery(req, budgetQuerySchema);
    return ok(await getBudgetProgress(principal.userId, parseIdParam(params.id, "Budget"), q.date));
  },
  { auth: "session-or-token", scopes: ["planning:read"] },
);

/** Mengganti seluruh isi budget (termasuk daftar kategori). */
export const PATCH = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Budget");
  const input = await parseJson(req, updateBudgetSchema);
  return ok(await updateBudget(principal.userId, id, input));
});

/** Hapus permanen. Untuk menyembunyikan saja, pakai /archive. */
export const DELETE = withApi<Params>(async ({ params, principal }) => {
  await deleteBudget(principal.userId, parseIdParam(params.id, "Budget"));
  return noContent();
});
