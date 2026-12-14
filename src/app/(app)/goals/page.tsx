import type { Metadata } from "next";
import { requireUser } from "@/server/auth/session";
import { db } from "@/server/db";
import { ensureUserJobs } from "@/server/jobs/daily";
import { listAccounts } from "@/server/modules/accounts/accounts.service";
import { listGoals } from "@/server/modules/goals/goals.service";
import { GoalsView } from "./goals-view";

export const metadata: Metadata = { title: "Tujuan Tabungan" };

export default async function GoalsPage() {
  const user = await requireUser();
  await ensureUserJobs(user.id);
  const [goals, accounts, profile] = await Promise.all([
    listGoals(user.id),
    listAccounts(user.id, { includeArchived: true }),
    db.userProfile.findUnique({ where: { userId: user.id }, select: { baseCurrency: true } }),
  ]);
  const base = profile?.baseCurrency ?? "IDR";

  return (
    <GoalsView
      goals={goals}
      // Tujuan hanya mendukung mata uang dasar, jadi hanya akun bermata uang itu yang bisa dipilih.
      accounts={accounts
        .filter((a) => a.currency === base)
        .map((a) => ({ id: a.id, name: a.name, archived: Boolean(a.archivedAt) }))}
    />
  );
}
