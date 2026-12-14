import { formatMoney, money } from "@/lib/money";
import { formatDecimal } from "@/lib/quantity";
import { metricOf, monthsFact } from "../insights.calculations";
import type { InsightFact, InsightRule } from "../insights.types";

/** Dana darurat di bawah target bulan (peringatan, dengan kekurangannya) atau sudah mencapai target (kabar baik). */
export const emergencyFundRule: InsightRule = {
  id: "emergency-fund",
  evaluate(ctx) {
    const m = metricOf(ctx, "emergencyFund");
    if (!m || m.value === null) return [];
    const months = money(m.value);
    const target = ctx.emergencyFundTargetMonths;
    const below = months.lt(target);
    const shortfall = m.inputs.find((i) => i.label === "Kekurangan dari target");
    const facts: InsightFact[] = [monthsFact("Dana darurat (bulan)", months), monthsFact("Target (bulan)", money(target))];
    if (below && shortfall) facts.push({ label: shortfall.label, value: shortfall.value, kind: "money" });
    return [
      {
        ruleId: "emergency-fund",
        key: `emergency-fund:${ctx.lastFullMonth}`,
        severity: below ? "warning" : "positive",
        title: below ? "Dana darurat belum mencapai target" : "Dana darurat mencapai target",
        body: below
          ? `Dana darurat setara ${formatDecimal(m.value, 2)} bulan pengeluaran dari target ${target} bulan` +
            (shortfall ? `; kurang ${formatMoney(shortfall.value, { currency: ctx.baseCurrency })}.` : ".")
          : `Dana darurat setara ${formatDecimal(m.value, 2)} bulan pengeluaran, memenuhi target ${target} bulan.`,
        href: "/analytics",
        formula: m.formula,
        facts,
        impact: below && shortfall ? shortfall.value : undefined,
      },
    ];
  },
};
