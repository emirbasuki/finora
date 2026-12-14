import { formatPercent, money } from "@/lib/money";
import { metricOf, ratioFact } from "../insights.calculations";
import type { InsightRule } from "../insights.types";

/** Liabilitas di atas 50% aset (atau ada liabilitas saat aset 0). */
export const debtToAssetRule: InsightRule = {
  id: "debt-to-asset",
  evaluate(ctx) {
    const m = metricOf(ctx, "debtToAsset");
    if (!m || m.status !== "attention") return [];
    return [
      {
        ruleId: "debt-to-asset",
        key: `debt-to-asset:${ctx.lastFullMonth}`,
        severity: "warning",
        title: "Utang tinggi dibanding aset",
        body: m.value === null ? "Aset 0 sementara ada liabilitas." : `Liabilitas mencapai ${formatPercent(m.value)} dari total aset (batas sehat 50%).`,
        href: "/debts",
        formula: m.formula,
        facts: m.value === null ? [] : [ratioFact("Utang terhadap aset", money(m.value))],
      },
    ];
  },
};
