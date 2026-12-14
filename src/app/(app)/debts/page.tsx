import type { Metadata } from "next";
import { today } from "@/lib/dates";
import { requireUser } from "@/server/auth/session";
import { db } from "@/server/db";
import { ensureUserJobs } from "@/server/jobs/daily";
import { listAccounts } from "@/server/modules/accounts/accounts.service";
import { getDebtBalances, listDebts } from "@/server/modules/debts/debts.service";
import { toApiString } from "@/lib/money";
import { DebtsView } from "./debts-view";

export const metadata: Metadata = { title: "Utang & Piutang" };

export default async function DebtsPage() {
  const user = await requireUser();
  await ensureUserJobs(user.id);
  const now = today();
  const profile = await db.userProfile.findUnique({ where: { userId: user.id }, select: { baseCurrency: true } });
  const base = profile?.baseCurrency ?? "IDR";
  const [debts, accounts, totals] = await Promise.all([
    listDebts(user.id),
    listAccounts(user.id, { includeArchived: true }),
    getDebtBalances(user.id, [now], base),
  ]);
  const balance = totals.balances.get(now)!;

  return (
    <DebtsView
      debts={debts}
      baseCurrency={base}
      totals={{ payable: toApiString(balance.payable), receivable: toApiString(balance.receivable), missingRates: totals.missing }}
      accounts={accounts.map((a) => ({
        id: a.id,
        name: a.name,
        currency: a.currency,
        type: a.type,
        archived: Boolean(a.archivedAt),
      }))}
    />
  );
}
