import type { Metadata } from "next";
import { requireUser } from "@/server/auth/session";
import { ensureUserJobs } from "@/server/jobs/daily";
import { listAccounts, summarizeAccounts } from "@/server/modules/accounts/accounts.service";
import { AccountsView } from "./accounts-view";

export const metadata: Metadata = { title: "Akun" };

export default async function AccountsPage({ searchParams }: { searchParams: Promise<{ archived?: string }> }) {
  const user = await requireUser();
  await ensureUserJobs(user.id);
  const showArchived = (await searchParams).archived === "1";
  const accounts = await listAccounts(user.id, { includeArchived: showArchived });
  return <AccountsView accounts={accounts} summary={summarizeAccounts(accounts)} showArchived={showArchived} />;
}
