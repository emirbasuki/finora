import type { Metadata } from "next";
import { requireUser } from "@/server/auth/session";
import { ensureUserJobs } from "@/server/jobs/daily";
import { listAccounts } from "@/server/modules/accounts/accounts.service";
import { listCategories } from "@/server/modules/categories/categories.service";
import { listRecurring } from "@/server/modules/recurring/recurring.service";
import { RecurringView } from "./recurring-view";

export const metadata: Metadata = { title: "Transaksi Berulang" };

export default async function RecurringPage() {
  const user = await requireUser();
  await ensureUserJobs(user.id);
  const [items, accounts, categories] = await Promise.all([
    listRecurring(user.id),
    listAccounts(user.id, { includeArchived: true }),
    listCategories(user.id, { includeArchived: true }),
  ]);

  return (
    <RecurringView
      items={items}
      accounts={accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency, archived: Boolean(a.archivedAt) }))}
      categories={categories.map((c) => ({
        id: c.id,
        name: c.name,
        kind: c.kind,
        archived: Boolean(c.archivedAt),
        children: c.children.map((ch) => ({ id: ch.id, name: ch.name, archived: Boolean(ch.archivedAt) })),
      }))}
    />
  );
}
