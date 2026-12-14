import type { InsightRule } from "../insights.types";

/** Ada mata uang tanpa kurs: sebagian angka belum dihitung. */
export const missingRatesRule: InsightRule = {
  id: "missing-rates",
  evaluate(ctx) {
    if (ctx.missingRates.length === 0) return [];
    return [
      {
        ruleId: "missing-rates",
        key: "missing-rates",
        severity: "info",
        title: "Kurs belum lengkap",
        body: `Kurs ${ctx.missingRates.join(", ")} belum diisi sehingga saldo dan transaksinya belum ikut dihitung.`,
        href: "/investments/rates",
        facts: [],
      },
    ];
  },
};
