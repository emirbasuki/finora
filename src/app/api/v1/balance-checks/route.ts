import { created, ok, parseJson, parseQuery, withApi } from "@/server/lib/api-handler";
import { createBalanceCheckSchema, listBalanceChecksQuery } from "@/server/modules/reconciliation/reconciliation.schema";
import { createBalanceCheck, listBalanceChecks } from "@/server/modules/reconciliation/reconciliation.service";

export const dynamic = "force-dynamic";

export const GET = withApi(
  async ({ req, principal }) => ok(await listBalanceChecks(principal.userId, parseQuery(req, listBalanceChecksQuery))),
  { auth: "session-or-token", scopes: ["accounts:read"] },
);

/** Cek saldo (rekonsiliasi). Bisa dari Shortcut dengan scope reconciliation:write. */
export const POST = withApi(
  async ({ req, principal }) => {
    const input = await parseJson(req, createBalanceCheckSchema);
    return created(await createBalanceCheck(principal.userId, input));
  },
  { auth: "session-or-token", scopes: ["reconciliation:write"] },
);
