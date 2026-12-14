import type { Metadata } from "next";
import { dateOnly, isDateOnly } from "@/lib/dates";
import { requireUser } from "@/server/auth/session";
import { ensureUserJobs } from "@/server/jobs/daily";
import { listBudgetProgress } from "@/server/modules/budgets/budgets.service";
import { listCategories } from "@/server/modules/categories/categories.service";
import { BudgetsView } from "./budgets-view";

export const metadata: Metadata = { title: "Budget" };

type Search = { date?: string; archived?: string };

export default async function BudgetsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requireUser();
  await ensureUserJobs(user.id);
  const sp = await searchParams;
  const ref = sp.date && isDateOnly(sp.date) ? dateOnly(sp.date) : undefined;
  const showArchived = sp.archived === "1";

  const [budgets, categories] = await Promise.all([
    listBudgetProgress(user.id, { ref, includeArchived: showArchived }),
    listCategories(user.id, { kind: "EXPENSE", includeArchived: true }),
  ]);

  return (
    <BudgetsView
      budgets={budgets}
      refDate={ref ?? null}
      showArchived={showArchived}
      categories={categories.map((c) => ({
        id: c.id,
        name: c.name,
        archived: Boolean(c.archivedAt),
        children: c.children.map((ch) => ({ id: ch.id, name: ch.name, archived: Boolean(ch.archivedAt) })),
      }))}
    />
  );
}
