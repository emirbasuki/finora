import { money } from "@/lib/money";
import { fmtMoney, moneyFact } from "../insights.calculations";
import type { InsightFact, InsightRule } from "../insights.types";

/** Tujuan tabungan aktif yang laju menabungnya tidak cukup untuk mencapai target pada tenggat. */
export const goalOffTrackRule: InsightRule = {
  id: "goal-off-track",
  evaluate(ctx) {
    return ctx.goals
      .filter((g) => g.status === "ACTIVE" && g.onTrack === false)
      .map((g) => {
        const facts: InsightFact[] = [moneyFact("Terkumpul", money(g.collected)), moneyFact("Kekurangan", money(g.shortfall))];
        if (g.requiredPerMonth) facts.push(moneyFact("Dibutuhkan per bulan", money(g.requiredPerMonth)));
        facts.push(moneyFact("Rata-rata 3 bulan", money(g.avg3m)));
        return {
          ruleId: "goal-off-track",
          key: `goal-off-track:${g.id}:${ctx.lastFullMonth}`,
          severity: "warning" as const,
          title: `Tujuan "${g.name}" belum on track`,
          body: g.requiredPerMonth
            ? `Perlu menabung ${fmtMoney(ctx, g.requiredPerMonth)} per bulan, sedangkan rata-rata 3 bulan terakhir ${fmtMoney(ctx, g.avg3m)}.`
            : `Laju menabung rata-rata 3 bulan terakhir ${fmtMoney(ctx, g.avg3m)} belum cukup mencapai target.`,
          href: "/goals",
          formula: "Dibutuhkan per bulan = kekurangan ÷ bulan tersisa; bandingkan dengan rata-rata setoran 3 bulan terakhir",
          facts,
          impact: g.shortfall,
        };
      });
  },
};
