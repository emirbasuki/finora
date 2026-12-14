import type { Metadata } from "next";
import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, LayoutDashboard, Minus, PiggyBank, Plus, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/shared/empty-state";
import { MoneyText } from "@/components/shared/money-text";
import { ProgressBar } from "@/components/shared/progress-bar";
import { PageHeader } from "@/components/shared/page-header";
import { bucketLabel } from "@/lib/chart-labels";
import { formatDate, PERIOD_LABELS } from "@/lib/dates";
import { ACCOUNT_TYPE_LABELS, BUDGET_STATUS_LABELS, TRANSACTION_TYPE_LABELS } from "@/lib/finance-labels";
import { formatMoney, formatPercent, money } from "@/lib/money";
import { cn } from "@/lib/utils";
import { requireUser } from "@/server/auth/session";
import { ensureUserJobs } from "@/server/jobs/daily";
import { db } from "@/server/db";
import { listBudgetProgress, type BudgetProgress } from "@/server/modules/budgets/budgets.service";
import { dashboardQuery } from "@/server/modules/dashboard/dashboard.schema";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";
import type { DashboardData } from "@/server/modules/dashboard/dashboard.types";
import type { TransactionView } from "@/server/modules/transactions/transactions.service";
import { CashFlowChart, IncomeExpenseChart, NetWorthChart } from "./dashboard-charts";
import { PeriodFilter } from "./period-filter";

export const metadata: Metadata = { title: "Dashboard" };

type Search = Record<string, string | string[] | undefined>;

export default async function DashboardPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requireUser(); // lihat aturan di requireUser(): setiap page memeriksa sesi sendiri
  await ensureUserJobs(user.id);

  const accountCount = await db.account.count({ where: { userId: user.id } });
  if (accountCount === 0) {
    return (
      <div className="space-y-6">
        <PageHeader title="Dashboard" description="Ringkasan aset, arus kas, dan kekayaan bersih kamu." />
        <EmptyState
          icon={LayoutDashboard}
          title="Belum ada data untuk diringkas"
          description="Mulai dengan menambahkan rekening bank, e-wallet, atau dompet tunai beserta saldonya saat ini."
          action={
            <Button nativeButton={false} render={<Link href="/accounts" />}>
              Tambah akun
            </Button>
          }
        />
      </div>
    );
  }

  const raw = Object.fromEntries(
    Object.entries(await searchParams).flatMap(([k, v]) => (typeof v === "string" && v !== "" ? [[k, v]] : [])),
  );
  const parsed = dashboardQuery.safeParse(raw);
  const [data, budgets] = await Promise.all([
    getDashboard(user.id, parsed.success ? parsed.data : dashboardQuery.parse({}), { includeRecent: true }),
    listBudgetProgress(user.id),
  ]);
  // Kartu Budget: 4 budget yang periodenya sedang berjalan, yang paling mendekati/melewati batas dulu.
  const topBudgets = budgets
    .filter((b) => b.period.phase === "ACTIVE")
    .sort((a, b) => b.ratio - a.ratio)
    .slice(0, 4);
  const currency = data.baseCurrency;
  const periodText =
    data.period === "custom"
      ? `${formatDate(data.range.start)} – ${formatDate(data.range.end)}`
      : `${PERIOD_LABELS[data.period]} (${formatDate(data.range.start)}${data.range.start === data.range.end ? "" : ` – ${formatDate(data.range.end)}`})`;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        description={`Ringkasan ${periodText}. Semua angka dihitung dari transaksi yang tercatat.`}
        actions={
          // key: state lokal filter ikut berganti saat URL berubah (mis. tombol Back).
          <PeriodFilter
            key={`${data.period}|${data.range.start}|${data.range.end}`}
            period={data.period}
            from={data.range.start}
            to={data.range.end}
          />
        }
      />

      {!parsed.success ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          {parsed.error.issues[0]?.message ?? "Filter periode tidak valid"}. Menampilkan bulan ini.
        </p>
      ) : null}
      {data.missingRates.length > 0 ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          Belum ada kurs untuk {data.missingRates.join(", ")}. Saldo dan transaksi dalam mata uang tersebut belum ikut dihitung.
        </p>
      ) : null}

      <WealthSection data={data} />
      <FlowSection data={data} />

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Pemasukan vs pengeluaran</CardTitle>
            <CardDescription>
              Per {data.granularity === "day" ? "hari" : data.granularity === "week" ? "minggu" : "bulan"}, {periodText}.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <IncomeExpenseChart points={data.incomeExpense} granularity={data.granularity} currency={currency} />
            <DataTable
              currency={currency}
              caption="Pemasukan dan pengeluaran per periode"
              headers={["Periode", "Pemasukan", "Pengeluaran", "Bersih"]}
              rows={data.incomeExpense
                .filter((p) => !money(p.income).isZero() || !money(p.expense).isZero())
                .map((p) => [bucketLabel(p.bucket, data.granularity, true), p.income, p.expense, p.net])}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Arus kas bulanan</CardTitle>
            <CardDescription>
              Pemasukan − pengeluaran, 12 bulan s.d. {bucketLabel(data.range.end, "month", true)}. Merah = defisit.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CashFlowChart points={data.monthlyCashFlow} currency={currency} />
            <DataTable
              currency={currency}
              caption="Arus kas bersih per bulan"
              headers={["Bulan", "Pemasukan", "Pengeluaran", "Bersih"]}
              rows={data.monthlyCashFlow.map((p) => [bucketLabel(p.bucket, "month", true), p.income, p.expense, p.net])}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Pengeluaran per kategori</CardTitle>
            <CardDescription>{periodText}. Subkategori digabung ke induknya.</CardDescription>
          </CardHeader>
          <CardContent>
            {data.expenseByCategory.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">Belum ada pengeluaran di periode ini.</p>
            ) : (
              <ShareBars
                currency={currency}
                label="Pengeluaran per kategori"
                items={data.expenseByCategory.map((c) => ({
                  key: c.categoryId ?? c.name,
                  name: c.name,
                  amount: c.amount,
                  share: c.share,
                  href: c.categoryId
                    ? `/transactions?categoryId=${c.categoryId}&period=custom&from=${data.range.start}&to=${data.range.end}`
                    : undefined,
                }))}
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Alokasi aset</CardTitle>
            <CardDescription>Aset per jenis akun, per {formatDate(data.asOf)}.</CardDescription>
          </CardHeader>
          <CardContent>
            {data.allocation.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">Belum ada aset bersaldo positif.</p>
            ) : (
              <ShareBars
                currency={currency}
                label="Alokasi aset"
                items={data.allocation.map((a) => ({
                  key: a.type,
                  name: ACCOUNT_TYPE_LABELS[a.type] ?? a.type,
                  amount: a.amount,
                  share: a.share,
                }))}
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Riwayat net worth</CardTitle>
            <CardDescription>
              Posisi akhir bulan, dihitung ulang dari ledger, termasuk sisa utang dan piutang. Nilai investasi menyusul di Tahap 8.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {data.netWorthHistory.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">Belum ada riwayat.</p>
            ) : (
              <>
                <NetWorthChart points={data.netWorthHistory} currency={currency} />
                <DataTable
                  currency={currency}
                  caption="Net worth akhir bulan"
                  headers={["Tanggal", "Aset", "Liabilitas", "Net worth"]}
                  rows={data.netWorthHistory.map((p) => [formatDate(p.date), p.assets, p.liabilities, p.netWorth])}
                />
              </>
            )}
          </CardContent>
        </Card>

        <BudgetCard budgets={topBudgets} />
      </div>

      <RecentTransactions items={data.recent ?? []} />
    </div>
  );
}

// ---------------------------------------------------------------------------

/** Rasio (number) → persen. formatPercent menerima nilai uang, jadi number dikirim sebagai string desimal. */
function pct(ratio: number): string {
  return formatPercent(ratio.toFixed(6));
}

function StatCard({
  title,
  value,
  hint,
  emphasis,
  children,
}: {
  title: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  emphasis?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription>{title}</CardDescription>
        <CardTitle className={cn("text-xl font-semibold", emphasis && "text-2xl")}>{value}</CardTitle>
      </CardHeader>
      {hint || children ? (
        <CardContent className="text-xs text-muted-foreground">
          {hint}
          {children}
        </CardContent>
      ) : null}
    </Card>
  );
}

function WealthSection({ data }: { data: DashboardData }) {
  const w = data.wealth;
  const currency = data.baseCurrency;
  return (
    <section aria-labelledby="wealth-heading" className="space-y-2">
      <h3 id="wealth-heading" className="text-sm font-medium text-muted-foreground">
        Kekayaan per {formatDate(data.asOf, "id-ID", "long")}
      </h3>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="col-span-2 lg:col-span-1">
          <StatCard
            title="Net worth"
            emphasis
            value={<MoneyText value={w.netWorth} currency={currency} />}
            hint="Total aset − total liabilitas"
          />
        </div>
        <StatCard
          title="Total aset"
          value={<MoneyText value={w.totalAssets} currency={currency} />}
          hint={
            money(w.debtReceivable).isZero() ? (
              "Σ saldo akun yang positif"
            ) : (
              <>
                Saldo positif + piutang <MoneyText value={w.debtReceivable} currency={currency} />
              </>
            )
          }
        />
        <StatCard
          title="Total liabilitas"
          value={<MoneyText value={w.totalLiabilities} currency={currency} />}
          hint={
            money(w.debtPayable).isZero() ? (
              "Kartu kredit, paylater, saldo minus"
            ) : (
              <>
                Kartu kredit, saldo minus + utang <MoneyText value={w.debtPayable} currency={currency} />
              </>
            )
          }
        />
        <StatCard title="Total tabungan" value={<MoneyText value={w.totalSavings} currency={currency} />} hint="Akun bertipe Tabungan" />
        <StatCard
          title="Nilai investasi"
          value={<MoneyText value={w.investmentValue} currency={currency} />}
          hint="Kas di akun investasi; portofolio di Tahap 8"
        />
      </div>
    </section>
  );
}

/** Perubahan terhadap periode sebelumnya, dengan ikon + teks (tidak hanya warna). */
function Delta({
  current,
  previous,
  goodWhenUp,
  versus,
  currency,
}: {
  current: string;
  previous: string;
  goodWhenUp: boolean;
  versus: string;
  currency: string;
}) {
  const prev = money(previous);
  const cur = money(current);
  if (prev.isZero()) return <span>Tidak ada data di {versus}</span>;
  const change = cur.minus(prev).dividedBy(prev.abs());
  const up = change.greaterThan(0);
  const flat = change.isZero();
  const good = flat ? null : up === goodWhenUp;
  const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className="inline-flex items-center gap-1">
      <Icon
        aria-hidden
        className={cn(
          "size-3.5",
          good === true && "text-emerald-600 dark:text-emerald-400",
          good === false && "text-red-600 dark:text-red-400",
        )}
      />
      {flat ? "Sama dengan" : `${up ? "Naik" : "Turun"} ${formatPercent(change.abs())} dari`} {versus}:{" "}
      {formatMoney(previous, { currency })}
    </span>
  );
}

function FlowSection({ data }: { data: DashboardData }) {
  const f = data.flow;
  const currency = data.baseCurrency;
  const versus = data.previousTruncated
    ? `periode yang sama sebelumnya (${formatDate(data.previous.start)} – ${formatDate(data.previous.end)})`
    : `periode sebelumnya (${formatDate(data.previous.start)} – ${formatDate(data.previous.end)})`;
  return (
    <section aria-labelledby="flow-heading" className="space-y-2">
      <h3 id="flow-heading" className="text-sm font-medium text-muted-foreground">
        Arus kas periode ini
      </h3>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard title="Pemasukan" value={<MoneyText value={f.income} currency={currency} />}>
          <Delta current={f.income} previous={f.previous.income} goodWhenUp versus={versus} currency={currency} />
        </StatCard>
        <StatCard title="Pengeluaran" value={<MoneyText value={f.expense} currency={currency} />}>
          <Delta
            current={f.expense}
            previous={f.previous.expense}
            goodWhenUp={false}
            versus={versus}
            currency={currency}
          />
        </StatCard>
        <StatCard title="Arus kas bersih" value={<MoneyText value={f.net} currency={currency} colorize showPlus />}>
          Pemasukan − pengeluaran. Transfer antar akun tidak dihitung.
        </StatCard>
        <StatCard
          title="Saving rate"
          value={f.savingRate === null ? "–" : pct(f.savingRate)}
          hint={
            f.savingRate === null
              ? "Belum ada pemasukan di periode ini"
              : `Arus kas bersih ÷ pemasukan. Di ${versus}: ${
                  f.previous.savingRate === null ? "–" : pct(f.previous.savingRate)
                }`
          }
        />
      </div>
    </section>
  );
}

/** Batang horizontal berperingkat: nama + nominal + persentase selalu terlihat (bukan hanya warna). */
function ShareBars({
  label,
  items,
  currency,
}: {
  label: string;
  currency: string;
  items: { key: string; name: string; amount: string; share: number; href?: string }[];
}) {
  return (
    <ul aria-label={label} className="space-y-3">
      {items.map((i) => {
        const name = i.href ? (
          <Link href={i.href} className="truncate hover:underline">
            {i.name}
          </Link>
        ) : (
          <span className="truncate">{i.name}</span>
        );
        return (
          <li key={i.key} className="space-y-1">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              {name}
              <span className="shrink-0 tabular-nums">
                <MoneyText value={i.amount} currency={currency} />
                <span className="ml-2 inline-block w-12 text-right text-xs text-muted-foreground">
                  {pct(i.share)}
                </span>
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
              <div className="h-full rounded-full bg-chart-1" style={{ width: `${Math.max(i.share * 100, 1)}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Tampilan tabel untuk grafik (aksesibilitas & angka persis). */
function DataTable({
  caption,
  headers,
  rows,
  currency,
}: {
  caption: string;
  headers: string[];
  rows: string[][];
  currency: string;
}) {
  if (rows.length === 0) return null;
  return (
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">Lihat sebagai tabel</summary>
      <div className="mt-2 max-h-64 overflow-auto">
        <table className="w-full text-xs">
          <caption className="sr-only">{caption}</caption>
          <thead className="text-muted-foreground">
            <tr className="border-b">
              {headers.map((h, i) => (
                <th key={h} scope="col" className={cn("py-1.5 font-medium", i === 0 ? "text-left" : "text-right")}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((r) => (
              <tr key={r[0]}>
                {r.map((cell, i) =>
                  i === 0 ? (
                    <th key={i} scope="row" className="py-1.5 text-left font-normal">
                      {cell}
                    </th>
                  ) : (
                    <td key={i} className="py-1.5 text-right">
                      <MoneyText value={cell} currency={currency} />
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function recentAmount(t: TransactionView): string {
  if (t.type === "TRANSFER") return t.amount;
  return t.entries.reduce((sum, e) => sum.plus(e.amount), money(0)).toFixed(4);
}

function RecentTransactions({ items }: { items: TransactionView[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Transaksi terbaru</CardTitle>
        <CardDescription>8 transaksi terakhir dari semua akun.</CardDescription>
        <CardAction>
          <Button variant="outline" size="sm" nativeButton={false} render={<Link href="/transactions" />}>
            Lihat semua
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <EmptyState icon={Wallet} title="Belum ada transaksi" className="p-6" />
        ) : (
          <ul className="-my-2 divide-y">
            {items.map((t) => {
              const entry = t.entries[0];
              const category = entry?.categoryName
                ? entry.parentCategoryName
                  ? `${entry.parentCategoryName} › ${entry.categoryName}`
                  : entry.categoryName
                : TRANSACTION_TYPE_LABELS[t.type];
              const account =
                t.type === "TRANSFER"
                  ? `${t.entries.find((e) => e.amount.startsWith("-"))?.accountName} → ${t.entries.find((e) => !e.amount.startsWith("-"))?.accountName}`
                  : entry?.accountName;
              return (
                <li key={t.id} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 truncate text-sm font-medium">
                      <span className="truncate">{t.description}</span>
                      {t.isRefund ? <Badge variant="outline">Refund</Badge> : null}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {[formatDate(t.date), category, account].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <MoneyText
                    value={recentAmount(t)}
                    currency={t.entries[0]?.currency ?? "IDR"}
                    colorize={t.type !== "TRANSFER"}
                    showPlus={t.type !== "TRANSFER"}
                    className={cn("text-sm font-medium", t.type === "TRANSFER" && "text-muted-foreground")}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

const BUDGET_TONE = { OK: "ok", WARNING: "warn", EXCEEDED: "danger" } as const;

/** Kartu Budget: top 4 budget periode berjalan menurut rasio terpakai. */
function BudgetCard({ budgets }: { budgets: BudgetProgress[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Budget</CardTitle>
        <CardDescription>Budget periode berjalan yang paling mendekati batas.</CardDescription>
        <CardAction>
          <Button variant="outline" size="sm" nativeButton={false} render={<Link href="/budgets" />}>
            Lihat semua
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {budgets.length === 0 ? (
          <EmptyState
            icon={PiggyBank}
            title="Belum ada budget berjalan"
            description="Buat budget bulanan atau mingguan untuk memantau pengeluaran per kategori."
            action={
              <Button nativeButton={false} render={<Link href="/budgets" />}>
                <Plus /> Buat budget
              </Button>
            }
            className="p-6"
          />
        ) : (
          <ul aria-label="Budget periode berjalan" className="space-y-4">
            {budgets.map((b) => {
              const percent = formatPercent(String(b.ratio), 0);
              return (
                <li key={b.id} className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <Link href="/budgets" className="truncate font-medium hover:underline">
                      {b.name}
                    </Link>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {percent} · {BUDGET_STATUS_LABELS[b.status]}
                    </span>
                  </div>
                  <ProgressBar
                    ratio={b.ratio}
                    tone={BUDGET_TONE[b.status]}
                    label={`Budget ${b.name}`}
                    valueText={`${percent} terpakai, ${BUDGET_STATUS_LABELS[b.status]}`}
                  />
                  <p className="text-xs text-muted-foreground">
                    <MoneyText value={b.spent} currency={b.currency} /> dari <MoneyText value={b.amount} currency={b.currency} />
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
