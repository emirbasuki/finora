import { toApiString } from "@/lib/money";
import { fmtMoney, moneyFact, monthLabel } from "../insights.calculations";
import type { InsightRule } from "../insights.types";

/** Arus kas bersih bulan selesai terakhir negatif (pengeluaran melebihi pemasukan). */
export const monthlyDeficitRule: InsightRule = {
  id: "monthly-deficit",
  notify: true,
  evaluate(ctx) {
    const t = ctx.monthTotals.find((m) => m.month === ctx.lastFullMonth);
    if (!t || !t.net.isNegative()) return [];
    const deficit = t.net.abs();
    return [
      {
        ruleId: "monthly-deficit",
        key: `monthly-deficit:${t.month}`,
        severity: "warning",
        title: `Pengeluaran melebihi pemasukan di ${monthLabel(t.month)}`,
        body: `Pemasukan ${fmtMoney(ctx, t.income)}, pengeluaran ${fmtMoney(ctx, t.expense)}; defisit ${fmtMoney(ctx, deficit)}.`,
        href: "/analytics",
        formula: "Arus kas bersih = Pemasukan − Pengeluaran (negatif = defisit)",
        facts: [moneyFact("Pemasukan", t.income), moneyFact("Pengeluaran", t.expense), moneyFact("Arus kas bersih", t.net)],
        impact: toApiString(deficit),
      },
    ];
  },
};
