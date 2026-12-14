import { describe, expect, it } from "vitest";
import type { DateOnly, YearMonth } from "@/lib/dates";
import { money } from "@/lib/money";
import { buildHealthMetrics, type HealthInput } from "@/server/modules/analytics/analytics.calculations";
import type { GoalView } from "@/server/modules/goals/goals.service";
import { runRules } from "./insights.calculations";
import type { CategoryMonthAmount, Insight, InsightContext, InsightRule, NetWorthPointCtx } from "./insights.types";
import { INSIGHT_RULES } from "./rules";
import { categorySpikeRule } from "./rules/category-spike";
import { debtToAssetRule } from "./rules/debt-to-asset";
import { emergencyFundRule } from "./rules/emergency-fund";
import { goalOffTrackRule } from "./rules/goal-off-track";
import { missingRatesRule } from "./rules/missing-rates";
import { monthlyDeficitRule } from "./rules/monthly-deficit";
import { netWorthTrendRule } from "./rules/net-worth-trend";
import { savingRateRule } from "./rules/saving-rate";

const ym = (v: string) => v as YearMonth;
const d = (v: string) => v as DateOnly;

const healthBase: HealthInput = {
  n: 3,
  income: money(30_000_000),
  expense: money(21_000_000),
  liquid: money(42_000_000),
  assets: money(100_000_000),
  liabilities: money(20_000_000),
  investment: money(25_000_000),
  debtPaid: money(0),
  targetMonths: 6,
};

function ctx(over: Partial<InsightContext> = {}): InsightContext {
  return {
    today: d("2026-12-14"),
    month: ym("2026-12"),
    lastFullMonth: ym("2026-11"),
    baseCurrency: "IDR",
    health: buildHealthMetrics(healthBase),
    emergencyFundTargetMonths: 6,
    monthTotals: [],
    monthly: [],
    netWorth: [],
    goals: [],
    missingRates: [],
    avgMonthlyIncome: money(0),
    ...over,
  };
}
const withHealth = (over: Partial<HealthInput>, c: Partial<InsightContext> = {}) =>
  ctx({ health: buildHealthMetrics({ ...healthBase, ...over }), ...c });

const exp = (month: string, id: string | null, name: string, amount: number): CategoryMonthAmount => ({
  month: ym(month),
  kind: "EXPENSE",
  categoryId: id,
  name,
  amount: money(amount),
});

describe("category-spike", () => {
  const run = (rows: CategoryMonthAmount[], income = 0) => categorySpikeRule.evaluate(ctx({ monthly: rows, avgMonthlyIncome: money(income) }));
  const hist = (id: string, amounts: number[]) => ["2026-10", "2026-09", "2026-08"].slice(0, amounts.length).map((m, i) => exp(m, id, "Makan", amounts[i]!));

  it("tepat 130% rata-rata dan selisih >= minimum memicu; sedikit di bawahnya tidak", () => {
    expect(run([...hist("a", [2_000_000, 2_000_000, 2_000_000]), exp("2026-11", "a", "Makan", 2_600_000)], 10_000_000)).toHaveLength(1);
    expect(run([...hist("a", [2_000_000, 2_000_000, 2_000_000]), exp("2026-11", "a", "Makan", 2_599_999)], 10_000_000)).toHaveLength(0);
  });

  it("selisih minimum: Rp100.000 tanpa pemasukan; 5% pemasukan bila lebih besar", () => {
    // avg 300rb, bulan ini 400rb: rasio 1,33 dan selisih persis 100rb -> memicu
    expect(run([...hist("a", [300_000, 300_000, 300_000]), exp("2026-11", "a", "Makan", 400_000)])).toHaveLength(1);
    expect(run([...hist("a", [300_000, 300_000, 300_000]), exp("2026-11", "a", "Makan", 399_000)])).toHaveLength(0);
    // pemasukan 10jt -> minimum 500rb; selisih 300rb tidak cukup
    expect(run([...hist("a", [1_000_000, 1_000_000, 1_000_000]), exp("2026-11", "a", "Makan", 1_300_000)], 10_000_000)).toHaveLength(0);
    expect(run([...hist("a", [1_000_000, 1_000_000, 1_000_000]), exp("2026-11", "a", "Makan", 1_500_000)], 10_000_000)).toHaveLength(1);
  });

  it("rata-rata hanya membagi bulan yang berdata; tanpa riwayat dilewati", () => {
    const one = run([exp("2026-10", "a", "Makan", 1_000_000), exp("2026-11", "a", "Makan", 1_400_000)]);
    expect(one).toHaveLength(1);
    expect(one[0]!.facts.find((f) => f.label === "Rata-rata sebelumnya")!.value).toBe("1000000.0000");
    expect(run([exp("2026-11", "b", "Baru", 5_000_000)])).toHaveLength(0);
  });

  it("maksimal 3, urut selisih terbesar; kunci memuat id kategori dan bulan; refund-only dilewati", () => {
    const rows: CategoryMonthAmount[] = [];
    for (const [id, base, cur] of [["a", 1_000_000, 2_000_000], ["b", 1_000_000, 3_000_000], ["c", 1_000_000, 1_500_000], ["e", 1_000_000, 5_000_000]] as const) {
      rows.push(exp("2026-10", id, id, base), exp("2026-11", id, id, cur));
    }
    rows.push(exp("2026-10", "r", "refund", 100_000), exp("2026-11", "r", "refund", -50_000));
    const out = run(rows);
    expect(out.map((i) => i.key)).toEqual(["category-spike:e:2026-11", "category-spike:b:2026-11", "category-spike:a:2026-11"]);
    expect(out.every((i) => i.severity === "warning" && i.ruleId === "category-spike")).toBe(true);
  });

  it("hanya pengeluaran bulan selesai terakhir yang dinilai", () => {
    expect(run([exp("2026-09", "a", "x", 1), exp("2026-10", "a", "x", 9_000_000)])).toHaveLength(0);
    const income: CategoryMonthAmount = { month: ym("2026-11"), kind: "INCOME", categoryId: "g", name: "Gaji", amount: money(9_000_000) };
    expect(run([{ ...income, month: ym("2026-10"), amount: money(1_000_000) }, income])).toHaveLength(0);
  });
});

describe("monthly-deficit", () => {
  const totals = (income: number, expense: number) => [
    { month: ym("2026-11"), income: money(income), expense: money(expense), net: money(income - expense) },
  ];
  it("net negatif memicu, nol/positif tidak", () => {
    const out = monthlyDeficitRule.evaluate(ctx({ monthTotals: totals(5_000_000, 5_000_001) }));
    expect(out).toHaveLength(1);
    expect(out[0]!.key).toBe("monthly-deficit:2026-11");
    expect(out[0]!.impact).toBe("1.0000");
    expect(monthlyDeficitRule.evaluate(ctx({ monthTotals: totals(5_000_000, 5_000_000) }))).toHaveLength(0);
    expect(monthlyDeficitRule.evaluate(ctx({ monthTotals: totals(5_000_000, 1) }))).toHaveLength(0);
    expect(monthlyDeficitRule.evaluate(ctx())).toHaveLength(0);
  });
});

describe("saving-rate", () => {
  // pemasukan 100: saving rate = (100 - expense) / 100
  const at = (expense: string) => savingRateRule.evaluate(withHealth({ income: money(100), expense: money(expense) }));
  it("batas 10% dan 20%", () => {
    expect(at("90.0001")[0]).toMatchObject({ severity: "warning" }); // 9,99%
    expect(at("90")).toHaveLength(0); // tepat 10%
    expect(at("80.0001")).toHaveLength(0); // 19,99%
    expect(at("80")[0]).toMatchObject({ severity: "positive", key: "saving-rate:2026-11" }); // tepat 20%
  });
  it("pemasukan 0 -> tidak ada insight", () => {
    expect(savingRateRule.evaluate(withHealth({ income: money(0) }))).toHaveLength(0);
  });
});

describe("emergency-fund", () => {
  // pengeluaran 21jt / 3 bulan = 7jt per bulan
  const at = (liquid: number) => emergencyFundRule.evaluate(withHealth({ liquid: money(liquid) }));
  it("di bawah target = peringatan dengan kekurangan; sama dengan target = kabar baik", () => {
    const below = at(41_930_000); // 5,99 bulan
    expect(below[0]).toMatchObject({ severity: "warning", key: "emergency-fund:2026-11" });
    expect(below[0]!.facts.find((f) => f.label === "Kekurangan dari target")!.value).toBe("70000.0000");
    expect(at(42_000_000)[0]).toMatchObject({ severity: "positive" });
  });
  it("pengeluaran 0 -> tidak ada insight", () => {
    expect(emergencyFundRule.evaluate(withHealth({ expense: money(0) }))).toHaveLength(0);
  });
});

describe("debt-to-asset", () => {
  const at = (liab: string, assets = "100") => debtToAssetRule.evaluate(withHealth({ liabilities: money(liab), assets: money(assets) }));
  it("> 50% memicu, tepat 50% tidak", () => {
    expect(at("50")).toHaveLength(0);
    expect(at("50.01")[0]).toMatchObject({ severity: "warning", key: "debt-to-asset:2026-11" });
    expect(at("0")).toHaveLength(0);
  });
  it("aset 0 dengan liabilitas memicu; aset 0 liabilitas 0 tidak", () => {
    expect(at("10", "0")).toHaveLength(1);
    expect(at("0", "0")).toHaveLength(0);
  });
});

describe("net-worth-trend", () => {
  const pt = (date: string, nw: number | string, hasData = true): NetWorthPointCtx => ({ date: d(date), assets: money(String(nw)), liabilities: money(0), netWorth: money(String(nw)), hasData });
  const at = (prev: string, cur: string, extra: NetWorthPointCtx[] = []) =>
    netWorthTrendRule.evaluate(ctx({ netWorth: [...extra, pt("2026-10-31", prev), pt("2026-11-30", cur), pt("2026-12-14", cur)] }));

  it("+5% tepat = kabar baik; di bawahnya tidak (bila bukan tertinggi)", () => {
    const high = pt("2026-03-31", 10_000);
    expect(at("100", "105", [high])[0]).toMatchObject({ severity: "positive", key: "net-worth:2026-11" });
    expect(at("100", "104.99", [high])).toHaveLength(0);
  });
  it("-5% tepat = peringatan", () => {
    expect(at("100", "95")[0]).toMatchObject({ severity: "warning" });
    expect(at("100", "95.01")).toHaveLength(0);
  });
  it("tertinggi dalam 12 bulan terakhir = kabar baik walau naik kecil", () => {
    const out = at("100", "101", [pt("2026-08-31", 90), pt("2026-09-30", 95)]);
    expect(out[0]).toMatchObject({ severity: "positive", title: "Net worth tertinggi dalam 12 bulan terakhir" });
  });
  it("tanpa pembanding atau pembanding 0 -> tidak ada insight", () => {
    expect(at("0", "100")).toHaveLength(0);
    expect(netWorthTrendRule.evaluate(ctx({ netWorth: [pt("2026-11-30", 100)] }))).toHaveLength(0);
    expect(netWorthTrendRule.evaluate(ctx({ netWorth: [pt("2026-10-31", 100, false), pt("2026-11-30", 200)] }))).toHaveLength(0);
  });
});

describe("goal-off-track dan missing-rates", () => {
  const goal = (over: Partial<GoalView>) =>
    ({ id: "g1", name: "Liburan", status: "ACTIVE", onTrack: false, requiredPerMonth: "500000.0000", avg3m: "100000.0000", collected: "0.0000", shortfall: "1500000.0000", ...over }) as GoalView;

  it("hanya tujuan ACTIVE dengan onTrack === false", () => {
    const out = goalOffTrackRule.evaluate(
      ctx({ goals: [goal({}), goal({ id: "g2", onTrack: true }), goal({ id: "g3", onTrack: null }), goal({ id: "g4", status: "ACHIEVED" })] }),
    );
    expect(out.map((i) => i.key)).toEqual(["goal-off-track:g1:2026-11"]);
  });

  it("missing-rates: info dengan tautan ke kurs, tanpa kunci bulan", () => {
    expect(missingRatesRule.evaluate(ctx())).toEqual([]);
    const out = missingRatesRule.evaluate(ctx({ missingRates: ["USD", "SGD"] }));
    expect(out[0]).toMatchObject({ severity: "info", key: "missing-rates", href: "/investments/rates" });
    expect(out[0]!.body).toContain("USD, SGD");
  });
});

describe("runRules", () => {
  const mk = (key: string, severity: Insight["severity"], impact?: string): Insight => ({ ruleId: key.split(":")[0]!, key, severity, title: key, body: "", facts: [], impact });
  const rule = (id: string, items: Insight[], notify = false): InsightRule => ({ id, notify, evaluate: () => items });

  it("urut warning -> positive -> info, lalu dampak terbesar; kunci ganda dibuang", () => {
    const out = runRules(
      [
        rule("a", [mk("i:1", "info"), mk("p:1", "positive"), mk("w:small", "warning", "10.0000")]),
        rule("b", [mk("w:big", "warning", "999.0000"), mk("w:small", "warning", "99999.0000")]),
      ],
      ctx(),
    );
    expect(out.map((i) => i.key)).toEqual(["w:big", "w:small", "p:1", "i:1"]);
    expect(out.find((i) => i.key === "w:small")!.impact).toBe("10.0000"); // yang pertama menang
  });

  it("onlyNotify hanya menjalankan aturan notify", () => {
    const out = runRules([rule("a", [mk("a:1", "warning")]), rule("b", [mk("b:1", "warning")], true)], ctx(), { onlyNotify: true });
    expect(out.map((i) => i.key)).toEqual(["b:1"]);
  });

  it("hanya monthly-deficit dan category-spike yang notify", () => {
    expect(INSIGHT_RULES.filter((r) => r.notify).map((r) => r.id).sort()).toEqual(["category-spike", "monthly-deficit"]);
    expect(INSIGHT_RULES.map((r) => r.id)).toHaveLength(8);
  });
});
