import { formatPercent, money, toApiString, ZERO, type Money } from "@/lib/money";
import { addMonthsKey } from "@/lib/dates";
import { ratioString } from "@/server/modules/analytics/analytics.calculations";
import { INSIGHT_CONFIG, spikeMinAbsolute } from "../insights.config";
import { categoryKeyPart, fmtMoney, moneyFact, monthLabel, ratioFact } from "../insights.calculations";
import type { Insight, InsightRule } from "../insights.types";

/**
 * Pengeluaran satu kategori induk pada bulan selesai terakhir >= 130% rata-rata 3 bulan sebelumnya
 * DAN selisihnya >= max(5% rata-rata pemasukan bulanan, nominal minimum). Rata-rata hanya membagi
 * jumlah bulan yang punya data kategori itu; kategori tanpa riwayat dilewati. Maksimal 3, selisih terbesar dulu.
 */
export const categorySpikeRule: InsightRule = {
  id: "category-spike",
  notify: true,
  evaluate(ctx) {
    const cfg = INSIGHT_CONFIG.spike;
    const last = ctx.lastFullMonth;
    const baseline = Array.from({ length: cfg.baselineMonths }, (_, i) => addMonthsKey(last, -(i + 1)));
    const minDiff = maxMoney(ctx.avgMonthlyIncome.times(cfg.minIncomeShare), money(spikeMinAbsolute(ctx.baseCurrency)));

    const candidates: { id: string | null; name: string; current: Money; avg: Money; diff: Money; months: number }[] = [];
    for (const row of ctx.monthly) {
      if (row.kind !== "EXPENSE" || row.month !== last || !row.amount.greaterThan(0)) continue;
      const history = ctx.monthly.filter(
        (r) => r.kind === "EXPENSE" && r.categoryId === row.categoryId && baseline.includes(r.month) && r.amount.greaterThan(0),
      );
      if (history.length === 0) continue;
      const avg = history.reduce((s, r) => s.plus(r.amount), ZERO).dividedBy(history.length);
      const diff = row.amount.minus(avg);
      if (row.amount.gte(avg.times(cfg.ratio)) && diff.gte(minDiff)) {
        candidates.push({ id: row.categoryId, name: row.name, current: row.amount, avg, diff, months: history.length });
      }
    }
    return candidates
      .sort((a, b) => b.diff.comparedTo(a.diff) || a.name.localeCompare(b.name))
      .slice(0, cfg.maxItems)
      .map((c): Insight => ({
        ruleId: "category-spike",
        key: `category-spike:${categoryKeyPart(c.id)}:${last}`,
        severity: "warning",
        title: `Pengeluaran ${c.name} melonjak`,
        body:
          `Pengeluaran ${c.name} pada ${monthLabel(last)} sebesar ${fmtMoney(ctx, c.current)}, ` +
          `${formatPercent(ratioString(c.current.dividedBy(c.avg)), 0)} dari rata-rata ${c.months} bulan sebelumnya (${fmtMoney(ctx, c.avg)}).`,
        href: "/analytics",
        formula: "Pengeluaran bulan selesai terakhir ÷ rata-rata bulan sebelumnya yang berdata; ditandai bila ≥ 130% dan selisihnya cukup besar",
        facts: [moneyFact("Bulan ini", c.current), moneyFact("Rata-rata sebelumnya", c.avg), moneyFact("Selisih", c.diff), ratioFact("Rasio", c.current.dividedBy(c.avg))],
        impact: toApiString(c.diff),
      }));
  },
};

function maxMoney(a: Money, b: Money): Money {
  return a.greaterThan(b) ? a : b;
}
