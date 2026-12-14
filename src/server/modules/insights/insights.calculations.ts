/**
 * Pembangun konteks dan penjalan aturan insight. Murni (tanpa DB) agar mudah diuji.
 */
import { addMonthsKey, monthRange, monthStart, type DateOnly, type YearMonth } from "@/lib/dates";
import { formatMoney, money, toApiString, ZERO, type Money } from "@/lib/money";
import { monthlyTotals, sumFlows, ratioString, monthsString } from "@/server/modules/analytics/analytics.calculations";
import type { AnalyticsData, ConvertedFlow, HealthMetric, MetricKey } from "@/server/modules/analytics/analytics.types";
import type { WealthSnapshot } from "@/server/modules/analytics/net-worth.calculations";
import type { GoalView } from "@/server/modules/goals/goals.service";
import type {
  CategoryMonthAmount,
  Insight,
  InsightContext,
  InsightFact,
  InsightRule,
  InsightSeverity,
} from "./insights.types";

// ---------------------------------------------------------------------------
// Pembantu teks
// ---------------------------------------------------------------------------

/** "2026-11" -> "November 2026". */
export function monthLabel(ym: YearMonth): string {
  return new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${monthStart(ym)}T00:00:00Z`));
}

export const fmtMoney = (ctx: Pick<InsightContext, "baseCurrency">, v: Money | string): string =>
  formatMoney(v, { currency: ctx.baseCurrency });

export const moneyFact = (label: string, v: Money): InsightFact => ({ label, value: toApiString(v), kind: "money" });
export const ratioFact = (label: string, v: Money): InsightFact => ({ label, value: ratioString(v), kind: "ratio" });
export const monthsFact = (label: string, v: Money): InsightFact => ({ label, value: monthsString(v), kind: "months" });

export function metricOf(ctx: InsightContext, key: MetricKey): HealthMetric | undefined {
  return ctx.health.find((m) => m.key === key);
}

/** Id kategori untuk kunci insight ("none" untuk tanpa kategori). */
export const categoryKeyPart = (id: string | null) => id ?? "none";

// ---------------------------------------------------------------------------
// Menjalankan aturan
// ---------------------------------------------------------------------------

const SEVERITY_RANK: Record<InsightSeverity, number> = { warning: 0, positive: 1, info: 2 };

/**
 * Menjalankan aturan, membuang kunci ganda (yang pertama menang), lalu mengurutkan:
 * warning -> positive -> info, lalu dampak terbesar, lalu kunci (stabil).
 * `onlyNotify`: hanya aturan bertanda notify (untuk job harian).
 */
export function runRules(rules: InsightRule[], ctx: InsightContext, opts: { onlyNotify?: boolean } = {}): Insight[] {
  const seen = new Set<string>();
  const out: Insight[] = [];
  for (const rule of rules) {
    if (opts.onlyNotify && !rule.notify) continue;
    for (const insight of rule.evaluate(ctx)) {
      if (seen.has(insight.key)) continue;
      seen.add(insight.key);
      out.push(insight);
    }
  }
  const impact = (i: Insight) => (i.impact ? money(i.impact) : ZERO);
  return out.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || impact(b).comparedTo(impact(a)) || a.key.localeCompare(b.key),
  );
}

// ---------------------------------------------------------------------------
// Konteks
// ---------------------------------------------------------------------------

/** Total per bulan per kategori induk untuk bulan-bulan tertentu (pemasukan dan pengeluaran). */
export function categoryMonthly(flows: ConvertedFlow[], months: YearMonth[]): CategoryMonthAmount[] {
  const wanted = new Set<string>(months);
  const acc = new Map<string, CategoryMonthAmount>();
  for (const r of flows) {
    const month = r.date.slice(0, 7) as YearMonth;
    if (!wanted.has(month)) continue;
    const key = `${month}|${r.type}|${r.categoryId ?? "none"}`;
    const cur = acc.get(key) ?? { month, kind: r.type, categoryId: r.categoryId, name: r.category ?? "Tanpa kategori", amount: ZERO };
    cur.amount = r.type === "INCOME" ? cur.amount.plus(r.value) : cur.amount.minus(r.value);
    acc.set(key, cur);
  }
  return [...acc.values()];
}

export type InsightContextInput = {
  today: DateOnly;
  data: AnalyticsData;
  flows: ConvertedFlow[];
  /** Titik riwayat net worth (urut naik; titik terakhir = asOf). */
  snapshots: WealthSnapshot[];
  goals: GoalView[];
};

/** Konteks dibangun sekali dari hasil analitik; semua aturan membaca konteks yang sama. */
export function buildInsightContext(input: InsightContextInput): InsightContext {
  const { data } = input;
  const last = data.window.lastFullMonth;
  const months = [3, 2, 1, 0].map((i) => addMonthsKey(last, -i));
  const totals = monthlyTotals(input.flows, months);
  const w = sumFlows(input.flows, { start: data.window.start, end: data.window.end });
  return {
    today: input.today,
    month: data.month,
    lastFullMonth: last,
    baseCurrency: data.baseCurrency,
    health: data.health,
    emergencyFundTargetMonths: data.emergencyFundTargetMonths,
    monthTotals: months.map((month) => {
      const t = totals.get(month)!;
      return { month, income: t.income, expense: t.expense, net: t.income.minus(t.expense) };
    }),
    monthly: categoryMonthly(input.flows, months),
    netWorth: input.snapshots.map((s) => ({
      date: s.date,
      assets: s.assets,
      liabilities: s.liabilities,
      netWorth: s.assets.minus(s.liabilities),
      hasData: !s.assets.isZero() || !s.liabilities.isZero(),
    })),
    goals: input.goals.filter((g) => g.status === "ACTIVE"),
    missingRates: data.missingRates,
    avgMonthlyIncome: data.window.n > 0 ? w.income.dividedBy(data.window.n) : ZERO,
  };
}

/** Akhir bulan sebagai kunci titik net worth. */
export const monthEndOf = (ym: YearMonth): DateOnly => monthRange(ym).end;

