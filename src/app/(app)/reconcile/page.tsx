import type { Metadata } from "next";
import { requireUser } from "@/server/auth/session";
import { listAccounts } from "@/server/modules/accounts/accounts.service";
import { getReconciliationOverview, listBalanceChecks } from "@/server/modules/reconciliation/reconciliation.service";
import { ReconcileView } from "./reconcile-view";

export const metadata: Metadata = { title: "Rekonsiliasi" };

export default async function ReconcilePage() {
  const user = await requireUser();
  const [overview, history, accounts] = await Promise.all([
    getReconciliationOverview(user.id),
    listBalanceChecks(user.id, { limit: 30 }),
    listAccounts(user.id),
  ]);
  const liability = new Map(accounts.map((a) => [a.id, a.isLiability]));
  return (
    <ReconcileView
      overview={overview.map((o) => ({ ...o, isLiability: liability.get(o.accountId) ?? false }))}
      history={history}
    />
  );
}
