import type { Metadata } from "next";
import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, BarChart3, Minus, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EmptyState } from "@/components/shared/empty-state";
import { MoneyText } from "@/components/shared/money-text";
import { PageHeader } from "@/components/shared/page-header";
import { bucketLabel } from "@/lib/chart-labels";
import { formatDate, isYearMonth, monthKey, today, type YearMonth } from "@/lib/dates";
import { formatPercent, money } from "@/lib/money";
import { cn } from "@/lib/utils";
import { requireUser } from "@/server/auth/session";
import { ensureUserJobs } from "@/server/jobs/daily";
import { netWorthQuery } from "@/server/modules/analytics/analytics.schema";
import { getNetWorthHistory } from "@/server/modules/analytics/analytics.service";
import {
  NET_WORTH_RANGES,
  type MetricDelta,
  type NetWorthChange,
  type NetWorthRange,
  type PeriodComparison,
  type YearTable,
} from "@/server/modules/analytics/analytics.types";
import { getAnalyticsWithInsights } from "@/server/modules/insights/insights.service";
import type { Insight } from "@/server/modules/insights/insights.types";
import { NetWorthChart } from "../dashboard/dashboard-charts";
import { YearlyNetChart } from "./analytics-charts";
import { formatFact } from "./format";
import { MetricCard } from "./metric-card";

export const metadata: Metadata = { title: "Analitik" };

type Search = Record<string, string | string[] | undefined>;

const RANGE_LABELS: Record<NetWorthRange, string> = { "1y": "1 tahun", "3y": "3 tahun", "5y": "5 tahun", "10y": "10 tahun" };

function first(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return s ? s : undefined;
}

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requireUser();
  await ensureUserJobs(user.id);

  const sp = await searchParams;
  const thisMonth = monthKey(today());
  const rawMonth = first(sp.month);
  let month: YearMonth | undefined;
  let notice: string | null = null;
  if (rawMonth !== undefined) {
    if (!isYearMonth(rawMonth)) notice = "Format bulan tidak valid";
    else if (rawMonth > thisMonth) notice = "Bulan tidak boleh melebihi bulan ini";
    else month = rawMonth;
  }
  if (notice) notice += ". Menampilkan bulan ini.";
  const rangeParsed = netWorthQuery.safeParse({ range: first(sp.range) });
  const range: NetWorthRange = rangeParsed.success ? rangeParsed.data.range : "1y";

  const [data, history] = await Promise.all([
    getAnalyticsWithInsights(user.id, { month }),
    getNetWorthHistory(user.id, { range }),
  ]);
  const currency = data.baseCurrency;
  const monthText = bucketLabel(`${data.month}-01`, "month", true);

  if (!data.hasData) {
    return (
      <div className="space-y-6">
        <PageHeader title="Analitik" description="Kesehatan keuangan, perbandingan periode, dan insight." />
        <EmptyState
          icon={BarChart3}
          title="Belum ada data untuk dianalisis"
          description="Tambahkan akun dan catat beberapa transaksi dulu. Analitik dihitung dari transaksi yang tercatat."
          action={
            <Button nativeButton={false} render={<Link href="/accounts" />}>
              Tambah akun
            </Button>
          }
        />
      </div>
    );
  }

  const w = data.window;
  const windowText =
    w.n === 0
      ? "Belum ada transaksi di jendela perhitungan."
      : `Berdasarkan ${w.n} bulan (${formatDate(w.start)} – ${formatDate(w.end)}).`;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Analitik"
        description={`Kesehatan keuangan, perbandingan periode, dan insight untuk ${monthText}${data.running ? " (bulan berjalan)" : ""}.`}
        actions={
          <form method="get" className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="range" value={range} />
            <div className="space-y-1">
              <Label htmlFor="analytics-month">Bulan</Label>
              <Input id="analytics-month" type="month" name="month" defaultValue={data.month} max={thisMonth} className="w-auto" required />
            </div>
            <Button type="submit" size="sm">
              Terapkan
            </Button>
            {data.month !== thisMonth ? (
              <Button variant="outline" size="sm" nativeButton={false} render={<Link href={`/analytics?range=${range}`} />}>
                Bulan ini
              </Button>
            ) : null}
          </form>
        }
      />

      {notice ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          {notice}
        </p>
      ) : null}
      {data.missingRates.length > 0 ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          Belum ada kurs untuk {data.missingRates.join(", ")}. Saldo, transaksi, dan aset dalam mata uang tersebut belum ikut dihitung.{" "}
          <Link href="/investments/rates" className="font-medium underline">
            Atur kurs
          </Link>
        </p>
      ) : null}

      <section aria-labelledby="health-heading" className="space-y-2">
        <h3 id="health-heading" className="text-sm font-medium text-muted-foreground">
          Kesehatan keuangan
        </h3>
        <p className="text-xs text-muted-foreground">
          {windowText} Posisi kekayaan per {formatDate(data.asOf, "id-ID", "long")}. Buka &quot;Rumus dan perhitungan&quot; di tiap kartu untuk
          melihat rumus, angka input, dan ambang.
        </p>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {data.health.map((m) => (
            <MetricCard key={m.key} metric={m} currency={currency} targetMonths={data.emergencyFundTargetMonths} />
          ))}
        </div>
      </section>

      <InsightsSection insights={data.insights} currency={currency} />

      <section aria-labelledby="compare-heading" className="space-y-2">
        <h3 id="compare-heading" className="text-sm font-medium text-muted-foreground">
          Perbandingan periode
        </h3>
        {/* Satu kolom: tiga kartu berdampingan terlalu sempit untuk 4 kolom angka. */}
        <div className="grid gap-4">
          <ComparisonCard title="Bulan ini vs bulan lalu (MoM)" cmp={data.mom} currency={currency} />
          <ComparisonCard title="Dengan bulan sama tahun lalu (YoY)" cmp={data.yoy} currency={currency} />
          <ComparisonCard title="Tahun berjalan (YTD) vs tahun lalu" cmp={data.ytd} currency={currency} />
        </div>
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Perubahan per kategori</CardTitle>
          <CardDescription>
            Kategori induk, {monthText} dibanding bulan lalu dan bulan sama tahun lalu. Urut dari selisih terbesar.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.categories.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Belum ada transaksi kategori untuk dibandingkan.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[44rem] text-sm">
                <caption className="sr-only">Perbandingan per kategori</caption>
                <thead className="text-xs text-muted-foreground">
                  <tr className="border-b">
                    <th scope="col" className="py-2 text-left font-medium">Kategori</th>
                    <th scope="col" className="py-2 text-right font-medium">{monthText}</th>
                    <th scope="col" className="py-2 text-right font-medium">Bulan lalu</th>
                    <th scope="col" className="py-2 text-right font-medium">Selisih</th>
                    <th scope="col" className="py-2 text-right font-medium">MoM</th>
                    <th scope="col" className="py-2 text-right font-medium">Bulan sama tahun lalu</th>
                    <th scope="col" className="py-2 text-right font-medium">YoY</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {data.categories.map((c) => (
                    <tr key={`${c.kind}:${c.categoryId ?? c.name}`}>
                      <th scope="row" className="py-2 text-left font-normal">
                        {c.name}{" "}
                        <Badge variant="outline">{c.kind === "INCOME" ? "Pemasukan" : "Pengeluaran"}</Badge>
                      </th>
                      <td className="py-2 text-right"><MoneyText value={c.current} currency={currency} /></td>
                      <td className="py-2 text-right"><MoneyText value={c.previous} currency={currency} /></td>
                      <td className="py-2 text-right"><MoneyText value={c.diffMoM} currency={currency} showPlus /></td>
                      <td className="py-2 text-right"><ChangeText change={c.changeMoM} goodWhenUp={c.kind === "INCOME"} /></td>
                      <td className="py-2 text-right"><MoneyText value={c.sameMonthLastYear} currency={currency} /></td>
                      <td className="py-2 text-right"><ChangeText change={c.changeYoY} goodWhenUp={c.kind === "INCOME"} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Tabel tahunan</CardTitle>
          <CardDescription>
            Arus kas per bulan, {data.yearly.current.year} dibanding {data.yearly.previous.year}. Grafik menunjukkan arus kas bersih.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <YearlyNetChart current={data.yearly.current} previous={data.yearly.previous} currency={currency} />
          <YearTableView table={data.yearly.current} currency={currency} />
          <YearTableView table={data.yearly.previous} currency={currency} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Riwayat net worth</CardTitle>
          <CardDescription>
            Posisi akhir bulan (titik terakhir = hari ini), dihitung ulang dari ledger. Rentang: {RANGE_LABELS[range]}.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <nav aria-label="Rentang riwayat net worth" className="inline-flex flex-wrap gap-1 rounded-lg bg-muted p-1">
            {NET_WORTH_RANGES.map((r) => (
              <Link
                key={r}
                href={`/analytics?${new URLSearchParams({ ...(month ? { month } : {}), range: r }).toString()}`}
                aria-current={r === range ? "true" : undefined}
                scroll={false}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  r === range && "bg-background text-foreground shadow-sm",
                )}
              >
                {RANGE_LABELS[r]}
              </Link>
            ))}
          </nav>
          {history.points.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Belum ada riwayat.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <SummaryStat title="Net worth saat ini">
                  <MoneyText value={history.summary.latest?.netWorth ?? "0"} currency={currency} />
                </SummaryStat>
                <SummaryStat title="Perubahan 1 bulan">
                  <NetWorthChangeText change={history.summary.change1m} currency={currency} />
                </SummaryStat>
                <SummaryStat title="Perubahan 12 bulan">
                  <NetWorthChangeText change={history.summary.change12m} currency={currency} />
                </SummaryStat>
                <SummaryStat title="Tertinggi">
                  {history.summary.peak ? (
                    <>
                      <MoneyText value={history.summary.peak.netWorth} currency={currency} />
                      <span className="block text-xs font-normal text-muted-foreground">{formatDate(history.summary.peak.date)}</span>
                    </>
                  ) : (
                    "–"
                  )}
                </SummaryStat>
              </div>
              <NetWorthChart points={history.points} currency={currency} />
              <details className="text-sm">
                <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">Lihat sebagai tabel</summary>
                <div className="mt-2 max-h-72 overflow-auto">
                  <table className="w-full min-w-[40rem] text-xs">
                    <caption className="sr-only">Net worth akhir bulan</caption>
                    <thead className="text-muted-foreground">
                      <tr className="border-b">
                        {["Tanggal", "Aset", "Liabilitas", "Net worth", "Portofolio", "Utang", "Piutang"].map((h, i) => (
                          <th key={h} scope="col" className={cn("py-1.5 font-medium", i === 0 ? "text-left" : "text-right")}>
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {history.points.map((p) => (
                        <tr key={p.date}>
                          <th scope="row" className="py-1.5 text-left font-normal">{formatDate(p.date)}</th>
                          {[p.assets, p.liabilities, p.netWorth, p.portfolioValue, p.debtPayable, p.debtReceivable].map((v, i) => (
                            <td key={i} className="py-1.5 text-right"><MoneyText value={v} currency={currency} /></td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------

function SummaryStat({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription>{title}</CardDescription>
        <CardTitle className="text-lg font-semibold">{children}</CardTitle>
      </CardHeader>
    </Card>
  );
}

function NetWorthChangeText({ change, currency }: { change: NetWorthChange | null; currency: string }) {
  if (!change) return <span>–</span>;
  return (
    <>
      <MoneyText value={change.diff} currency={currency} colorize showPlus />
      <span className="block text-xs font-normal text-muted-foreground">
        {change.change === null ? "Tanpa pembanding persen" : `${money(change.change).isNegative() ? "" : "+"}${formatPercent(change.change)}`} sejak{" "}
        {formatDate(change.previousDate)}
      </span>
    </>
  );
}

/** Perubahan relatif dengan ikon + teks (tidak hanya warna). */
function ChangeText({ change, goodWhenUp }: { change: string | null; goodWhenUp: boolean }) {
  if (change === null) return <span className="text-muted-foreground">–</span>;
  const c = money(change);
  const flat = c.isZero();
  const up = c.greaterThan(0);
  const good = flat ? null : up === goodWhenUp;
  const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
      <Icon
        aria-hidden
        className={cn(
          "size-3.5",
          good === true && "text-emerald-600 dark:text-emerald-400",
          good === false && "text-red-600 dark:text-red-400",
        )}
      />
      {flat ? "Sama" : `${up ? "Naik" : "Turun"} ${formatPercent(c.abs())}`}
    </span>
  );
}

function rangeText(r: { start: string; end: string }): string {
  return r.start === r.end ? formatDate(r.start as never) : `${formatDate(r.start as never)} – ${formatDate(r.end as never)}`;
}

function ComparisonCard({ title, cmp, currency }: { title: string; cmp: PeriodComparison; currency: string }) {
  const rows: { label: string; d: MetricDelta; goodWhenUp: boolean; ratio?: boolean }[] = [
    { label: "Pemasukan", d: cmp.income, goodWhenUp: true },
    { label: "Pengeluaran", d: cmp.expense, goodWhenUp: false },
    { label: "Arus kas bersih", d: cmp.net, goodWhenUp: true },
    { label: "Saving rate", d: cmp.savingRate, goodWhenUp: true, ratio: true },
  ];
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          Sekarang: {rangeText(cmp.currentRange)}. Pembanding: {rangeText(cmp.previousRange)}
          {cmp.truncated ? " (dipotong ke jumlah hari yang sama)" : ""}.
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full min-w-[22rem] text-xs">
          <caption className="sr-only">{title}</caption>
          <thead className="text-muted-foreground">
            <tr className="border-b">
              <th scope="col" className="py-1.5 text-left font-medium">Metrik</th>
              <th scope="col" className="py-1.5 text-right font-medium">Sekarang</th>
              <th scope="col" className="py-1.5 text-right font-medium">Pembanding</th>
              <th scope="col" className="py-1.5 text-right font-medium">Perubahan</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map(({ label, d, goodWhenUp, ratio }) => (
              <tr key={label}>
                <th scope="row" className="py-1.5 text-left font-normal">{label}</th>
                <td className="py-1.5 text-right tabular-nums">
                  {d.current === null ? "–" : ratio ? formatPercent(d.current) : <MoneyText value={d.current} currency={currency} />}
                </td>
                <td className="py-1.5 text-right tabular-nums">
                  {d.previous === null ? "–" : ratio ? formatPercent(d.previous) : <MoneyText value={d.previous} currency={currency} />}
                </td>
                <td className="py-1.5 text-right">
                  {ratio ? (
                    d.diff === null ? (
                      "–"
                    ) : (
                      <span className="tabular-nums">
                        {money(d.diff).isNegative() || money(d.diff).isZero() ? "" : "+"}
                        {formatPercent(d.diff)} poin
                      </span>
                    )
                  ) : (
                    <ChangeText change={d.change} goodWhenUp={goodWhenUp} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

function YearTableView({ table, currency }: { table: YearTable; currency: string }) {
  return (
    <details open={false} className="text-sm">
      <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
        Tabel arus kas {table.year}
      </summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[34rem] text-xs">
          <caption className="sr-only">Arus kas bulanan {table.year}</caption>
          <thead className="text-muted-foreground">
            <tr className="border-b">
              {["Bulan", "Pemasukan", "Pengeluaran", "Bersih", "Saving rate"].map((h, i) => (
                <th key={h} scope="col" className={cn("py-1.5 font-medium", i === 0 ? "text-left" : "text-right")}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {table.months.map((m) => (
              <tr key={m.month}>
                <th scope="row" className="py-1.5 text-left font-normal">{bucketLabel(`${m.month}-01`, "month", true)}</th>
                <td className="py-1.5 text-right"><MoneyText value={m.income} currency={currency} /></td>
                <td className="py-1.5 text-right"><MoneyText value={m.expense} currency={currency} /></td>
                <td className="py-1.5 text-right"><MoneyText value={m.net} currency={currency} colorize /></td>
                <td className="py-1.5 text-right tabular-nums">{formatPercent(m.savingRate)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t font-medium">
            <tr>
              <th scope="row" className="py-1.5 text-left">Total {table.year}</th>
              <td className="py-1.5 text-right"><MoneyText value={table.total.income} currency={currency} /></td>
              <td className="py-1.5 text-right"><MoneyText value={table.total.expense} currency={currency} /></td>
              <td className="py-1.5 text-right"><MoneyText value={table.total.net} currency={currency} colorize /></td>
              <td className="py-1.5 text-right tabular-nums">{formatPercent(table.total.savingRate)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </details>
  );
}

const SEVERITY: Record<Insight["severity"], { label: string; className: string }> = {
  warning: { label: "Peringatan", className: "bg-amber-500/15 text-amber-800 dark:text-amber-300" },
  positive: { label: "Positif", className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  info: { label: "Info", className: "bg-muted text-muted-foreground" },
};

function InsightsSection({ insights, currency }: { insights: Insight[]; currency: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Insight</CardTitle>
        <CardDescription>Temuan otomatis dari aturan tetap (bukan AI), dihitung ulang setiap halaman dibuka.</CardDescription>
      </CardHeader>
      <CardContent>
        {insights.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Belum ada insight untuk periode ini.</p>
        ) : (
          <ul aria-label="Daftar insight" className="divide-y">
            {insights.map((i) => (
              <li key={i.key} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className={cn("border-transparent", SEVERITY[i.severity].className)}>
                    {i.severity === "warning" ? <TriangleAlert aria-hidden /> : null}
                    {SEVERITY[i.severity].label}
                  </Badge>
                  <p className="text-sm font-medium">{i.title}</p>
                </div>
                <p className="text-sm text-muted-foreground">{i.body}</p>
                {i.facts.length > 0 || i.formula ? (
                  <details className="text-xs">
                    <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Rumus dan angka</summary>
                    <div className="mt-1.5 space-y-1.5">
                      {i.formula ? <p>{i.formula}</p> : null}
                      <dl className="space-y-1">
                        {i.facts.map((f) => (
                          <div key={f.label} className="flex items-baseline justify-between gap-3">
                            <dt className="text-muted-foreground">{f.label}</dt>
                            <dd className="text-right font-medium tabular-nums">{formatFact(f.value, f.kind, currency)}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  </details>
                ) : null}
                {i.href ? (
                  <Link href={i.href} className="text-xs font-medium underline">
                    Lihat detail
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
