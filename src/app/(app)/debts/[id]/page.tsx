import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireUser } from "@/server/auth/session";
import { AppError } from "@/server/lib/errors";
import { ensureUserJobs } from "@/server/jobs/daily";
import { listAccounts } from "@/server/modules/accounts/accounts.service";
import { getDebt } from "@/server/modules/debts/debts.service";
import { DebtDetail } from "../debt-detail";

export const metadata: Metadata = { title: "Detail Utang & Piutang" };

export default async function DebtDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  await ensureUserJobs(user.id);
  const { id } = await params;
  // ID bukan UUID atau milik orang lain → 404 (jangan membocorkan keberadaannya).
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(id)) notFound();
  const debt = await getDebt(user.id, id).catch((err: unknown) => {
    if (err instanceof AppError && err.code === "NOT_FOUND") notFound();
    throw err;
  });
  const accounts = await listAccounts(user.id, { includeArchived: true });

  return (
    <DebtDetail
      debt={debt}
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
