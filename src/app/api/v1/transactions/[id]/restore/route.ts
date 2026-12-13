import { ok, parseIdParam, withApi } from "@/server/lib/api-handler";
import { restoreTransaction } from "@/server/modules/transactions/transactions.service";

export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async ({ params, principal }) =>
  ok(await restoreTransaction(principal.userId, parseIdParam(params.id, "Transaksi"))),
);
