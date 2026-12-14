import { formatPercent, money } from "@/lib/money";
import { INSIGHT_CONFIG } from "../insights.config";
import { metricOf, ratioFact } from "../insights.calculations";
import type { InsightRule } from "../insights.types";

/** Saving rate 3 bulan penuh terakhir: < 10% peringatan, >= 20% kabar baik. */
export const savingRateRule: InsightRule = {
  id: "saving-rate",
  evaluate(ctx) {
    const m = metricOf(ctx, "savingRate");
    if (!m || m.value === null) return [];
    const rate = money(m.value);
    const cfg = INSIGHT_CONFIG.savingRate;
    const below = rate.lt(cfg.warnBelow);
    if (!below && !rate.gte(cfg.positiveFrom)) return [];
    return [
      {
        ruleId: "saving-rate",
        key: `saving-rate:${ctx.lastFullMonth}`,
        severity: below ? "warning" : "positive",
        title: below ? "Saving rate rendah" : "Saving rate sehat",
        body: below
          ? `Kamu hanya menyisihkan ${formatPercent(m.value)} dari pemasukan (target minimal 10%).`
          : `Kamu menyisihkan ${formatPercent(m.value)} dari pemasukan. Pertahankan.`,
        href: "/analytics",
        formula: m.formula,
        facts: [ratioFact("Saving rate", rate)],
      },
    ];
  },
};
