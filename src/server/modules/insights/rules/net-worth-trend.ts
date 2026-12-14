import { formatPercent, toApiString } from "@/lib/money";
import { addMonthsKey } from "@/lib/dates";
import { ratioString } from "@/server/modules/analytics/analytics.calculations";
import { INSIGHT_CONFIG } from "../insights.config";
import { fmtMoney, monthEndOf, moneyFact, monthLabel, ratioFact } from "../insights.calculations";
import type { Insight, InsightRule } from "../insights.types";

/**
 * Perubahan net worth bulan selesai terakhir (akhir bulan itu vs akhir bulan sebelumnya):
 * >= +5% atau menjadi yang tertinggi dalam riwayat = kabar baik; <= −5% = peringatan.
 */
export const netWorthTrendRule: InsightRule = {
  id: "net-worth-trend",
  evaluate(ctx) {
    const end = monthEndOf(ctx.lastFullMonth);
    const prevEnd = monthEndOf(addMonthsKey(ctx.lastFullMonth, -1));
    const cur = ctx.netWorth.find((p) => p.date === end);
    const prev = ctx.netWorth.find((p) => p.date === prevEnd);
    if (!cur || !prev || !prev.hasData || prev.netWorth.isZero()) return [];

    const diff = cur.netWorth.minus(prev.netWorth);
    const change = diff.dividedBy(prev.netWorth.abs());
    const threshold = INSIGHT_CONFIG.netWorth.changeThreshold;
    // Tertinggi dibandingkan titik riwayat konteks (13 akhir bulan = 12 bulan terakhir) sampai akhir bulan itu;
    // bukan "sepanjang riwayat" karena konteks insight tidak memuat seluruh riwayat.
    const withData = ctx.netWorth.filter((p) => p.hasData && p.date <= end);
    const isPeak = withData.length >= 3 && diff.greaterThan(0) && withData.every((p) => p.date === end || cur.netWorth.greaterThan(p.netWorth));

    let severity: Insight["severity"];
    let title: string;
    if (change.lte(`-${threshold}`)) {
      severity = "warning";
      title = "Net worth turun";
    } else if (isPeak) {
      severity = "positive";
      title = "Net worth tertinggi dalam 12 bulan terakhir";
    } else if (change.gte(threshold)) {
      severity = "positive";
      title = "Net worth naik";
    } else return [];

    const pct = formatPercent(ratioString(change));
    return [
      {
        ruleId: "net-worth-trend",
        key: `net-worth:${ctx.lastFullMonth}`,
        severity,
        title,
        body: `Net worth akhir ${monthLabel(ctx.lastFullMonth)} ${fmtMoney(ctx, cur.netWorth)}, berubah ${pct} (${fmtMoney(ctx, diff)}) dari bulan sebelumnya.`,
        href: "/analytics",
        formula: "Perubahan = (Net worth akhir bulan − Net worth akhir bulan sebelumnya) ÷ |Net worth akhir bulan sebelumnya|",
        facts: [moneyFact("Net worth", cur.netWorth), moneyFact("Bulan sebelumnya", prev.netWorth), ratioFact("Perubahan", change)],
        impact: toApiString(diff.abs()),
      },
    ];
  },
};
