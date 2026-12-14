import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireUser } from "@/server/auth/session";
import { AppError } from "@/server/lib/errors";
import { ensureUserJobs } from "@/server/jobs/daily";
import { listAccounts } from "@/server/modules/accounts/accounts.service";
import { getInvestment } from "@/server/modules/investments/investments.service";
import { InvestmentDetail } from "../investment-detail";

export const metadata: Metadata = { title: "Detail Aset" };

export default async function InvestmentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  await ensureUserJobs(user.id);
  const { id } = await params;
  // ID bukan UUID atau milik orang lain → 404 (jangan membocorkan keberadaannya).
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(id)) notFound();
  const investment = await getInvestment(user.id, id).catch((err: unknown) => {
    if (err instanceof AppError && err.code === "NOT_FOUND") notFound();
    throw err;
  });
  const accounts = await listAccounts(user.id, { includeArchived: true });

  return (
    <InvestmentDetail
      investment={investment}
      accounts={accounts
        .filter((a) => a.type === "INVESTMENT")
        .map((a) => ({ id: a.id, name: a.name, currency: a.currency, type: a.type, archived: Boolean(a.archivedAt) }))}
    />
  );
}
