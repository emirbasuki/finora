import { created, ok, parseJson, withApi } from "@/server/lib/api-handler";
import { createDebtSchema } from "@/server/modules/debts/debts.schema";
import { createDebt, listDebts } from "@/server/modules/debts/debts.service";

export const dynamic = "force-dynamic";

export const GET = withApi(async ({ principal }) => ok({ items: await listDebts(principal.userId) }), {
  auth: "session-or-token",
  scopes: ["planning:read"],
});

/** Buat utang/piutang; disbursementAccountId opsional mencatat pencairan ke buku besar; schedule opsional (FLAT | MANUAL). */
export const POST = withApi(async ({ req, principal }) => {
  const input = await parseJson(req, createDebtSchema);
  return created(await createDebt(principal.userId, input));
});
