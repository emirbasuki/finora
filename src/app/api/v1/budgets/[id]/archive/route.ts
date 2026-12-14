import { ok, parseIdParam, withApi } from "@/server/lib/api-handler";
import { setBudgetArchived } from "@/server/modules/budgets/budgets.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

/** Arsipkan budget. */
export const POST = withApi<Params>(async ({ params, principal }) =>
  ok(await setBudgetArchived(principal.userId, parseIdParam(params.id, "Budget"), true)),
);

/** Kembalikan dari arsip. */
export const DELETE = withApi<Params>(async ({ params, principal }) =>
  ok(await setBudgetArchived(principal.userId, parseIdParam(params.id, "Budget"), false)),
);
