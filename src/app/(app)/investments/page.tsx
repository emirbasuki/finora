import type { Metadata } from "next";
import { requireUser } from "@/server/auth/session";
import { ensureUserJobs } from "@/server/jobs/daily";
import { listAccounts } from "@/server/modules/accounts/accounts.service";
import { listPortfolio } from "@/server/modules/investments/investments.service";
import { PortfolioView } from "./portfolio-view";

export const metadata: Metadata = { title: "Portofolio" };

type Search = Record<string, string | string[] | undefined>;

export default async function InvestmentsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requireUser();
  await ensureUserJobs(user.id);
  const sp = await searchParams;
  const includeArchived = sp.archived === "1";
  const [portfolio, accounts] = await Promise.all([
    listPortfolio(user.id, { includeArchived }),
    listAccounts(user.id, { includeArchived: true }),
  ]);

  return (
    <PortfolioView
      portfolio={portfolio}
      includeArchived={includeArchived}
      accounts={accounts
        .filter((a) => a.type === "INVESTMENT")
        .map((a) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, archived: Boolean(a.archivedAt) }))}
    />
  );
}
