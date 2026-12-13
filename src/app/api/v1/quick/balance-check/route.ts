import { created, parseJson, withApi } from "@/server/lib/api-handler";
import { quickBalanceCheckSchema } from "@/server/modules/quick/quick.schema";
import { quickBalanceCheck } from "@/server/modules/quick/quick.service";

export const dynamic = "force-dynamic";

/** Cek saldo cepat dari iOS Shortcut: { "account": "BCA", "balance": "8.250.000" }. */
export const POST = withApi(
  async ({ req, principal }) => {
    const input = await parseJson(req, quickBalanceCheckSchema);
    return created(await quickBalanceCheck(principal.userId, input));
  },
  { auth: "session-or-token", scopes: ["reconciliation:write"] },
);
