import type { Metadata } from "next";
import { today } from "@/lib/dates";
import { isTxPeriod, resolvePeriod } from "@/lib/transaction-period";
import { requireUser } from "@/server/auth/session";
import { ensureUserJobs } from "@/server/jobs/daily";
import { listAccounts } from "@/server/modules/accounts/accounts.service";
import { listCategories } from "@/server/modules/categories/categories.service";
import { listTransactionsQuery } from "@/server/modules/transactions/transactions.schema";
import { listTransactions } from "@/server/modules/transactions/transactions.service";
import { TransactionsView } from "./transactions-view";

export const metadata: Metadata = { title: "Transaksi" };

type Search = Record<string, string | string[] | undefined>;

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requireUser();
  await ensureUserJobs(user.id);
  const raw = Object.fromEntries(
    Object.entries(await searchParams).flatMap(([k, v]) => (typeof v === "string" && v !== "" ? [[k, v]] : [])),
  ) as Record<string, string>;

  const period = isTxPeriod(raw.period) ? raw.period : "this_month";
  const range = resolvePeriod(period, today(), { from: raw.from, to: raw.to });
  const parsed = listTransactionsQuery.safeParse({ ...raw, from: range.from, to: range.to });
  // Parameter URL yang rusak (mis. rentang terbalik) tidak membuat halaman error:
  // kembali ke filter bawaan bulan ini dan beri tahu pengguna.
  const fallback = resolvePeriod("this_month", today());
  const query = parsed.success ? parsed.data : listTransactionsQuery.parse({ from: fallback.from, to: fallback.to });
  const effectivePeriod = parsed.success ? period : "this_month";
  const effectiveRange = parsed.success ? range : fallback;

  const [list, accounts, categories] = await Promise.all([
    listTransactions(user.id, query),
    listAccounts(user.id, { includeArchived: true }),
    listCategories(user.id, { includeArchived: true }),
  ]);

  return (
    <TransactionsView
      list={list}
      invalidFilter={!parsed.success}
      filters={{
        period: effectivePeriod,
        from: effectiveRange.from ?? "",
        to: effectiveRange.to ?? "",
        accountId: query.accountId ?? "",
        categoryId: query.categoryId ?? "",
        type: query.type?.join(",") ?? "",
        q: query.q ?? "",
        sort: query.sort,
        deleted: query.deleted,
      }}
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
