import { describe, expect, it } from "vitest";
import type { DateOnly, YearMonth } from "@/lib/dates";
import { money } from "@/lib/money";
import {
  buildHealthMetrics,
  buildYearTable,
  categoryTotals,
  comparePeriods,
  compareCategories,
  comparisonRanges,
  debtServiceStatus,
  debtToAssetStatus,
  emergencyFundStatus,
  lastFullMonthOf,
  monthlyTotals,
  moneyDelta,
  ratioDelta,
  savingRateStatus,
  windowFor,
  type HealthInput,
} from "./analytics.calculations";
import type { ConvertedFlow, FlowKind } from "./analytics.types";

const d = (v: string) => v as DateOnly;
const ym = (v: string) => v as YearMonth;

function flow(date: string, type: FlowKind, amount: number, cat: [string | null, string | null] = ["c1", "Makan"]): ConvertedFlow {
  const signed = type === "EXPENSE" ? -amount : amount;
  return { date, type, currency: "IDR", categoryId: cat[0], category: cat[1], total: String(signed), value: money(signed) };
}

const base: HealthInput = {
  n: 3,
  income: money(30_000_000),
  expense: money(21_000_000),
  liquid: money(42_000_000),
  assets: money(100_000_000),
  liabilities: money(20_000_000),
  investment: money(25_000_000),
  debtPaid: money(6_000_000),
  targetMonths: 6,
};
const metricOf = (i: Partial<HealthInput>, key: string) => buildHealthMetrics({ ...base, ...i }).find((m) => m.key === key)!;

describe("windowFor / lastFullMonthOf", () => {
  it("bulan berjalan: jendela = 3 bulan penuh sebelumnya", () => {
    const w = windowFor(ym("2026-12"), d("2026-12-14"), ym("2025-01"));
    expect(w.months).toEqual(["2026-09", "2026-10", "2026-11"]);
    expect(w.start).toBe("2026-09-01");
    expect(w.end).toBe("2026-11-30");
    expect(w.n).toBe(3);
    expect(w.lastFullMonth).toBe("2026-11");
  });

  it("bulan selesai: jendela berakhir di bulan itu sendiri", () => {
    const w = windowFor(ym("2026-10"), d("2026-12-14"), ym("2025-01"));
    expect(w.months).toEqual(["2026-08", "2026-09", "2026-10"]);
    expect(w.end).toBe("2026-10-31");
  });

  it("Januari melewati batas tahun", () => {
    expect(windowFor(ym("2026-01"), d("2026-12-14"), null).months).toEqual(["2025-11", "2025-12", "2026-01"]);
    expect(windowFor(ym("2026-01"), d("2026-01-15"), null).months).toEqual(["2025-10", "2025-11", "2025-12"]);
  });

  it("hari terakhir bulan masih dianggap berjalan; hari berikutnya selesai", () => {
    expect(lastFullMonthOf(ym("2026-12"), d("2026-12-31"))).toBe("2026-11");
    expect(lastFullMonthOf(ym("2026-12"), d("2027-01-01"))).toBe("2026-12");
  });

  it("n = bulan di jendela sejak transaksi pertama (0..3)", () => {
    expect(windowFor(ym("2026-12"), d("2026-12-14"), ym("2026-11")).n).toBe(1);
    expect(windowFor(ym("2026-12"), d("2026-12-14"), ym("2026-10")).n).toBe(2);
    expect(windowFor(ym("2026-12"), d("2026-12-14"), ym("2026-09")).n).toBe(3);
    expect(windowFor(ym("2026-12"), d("2026-12-14"), ym("2026-12")).n).toBe(0);
    expect(windowFor(ym("2026-12"), d("2026-12-14"), null).n).toBe(0);
  });
});

describe("metrik kesehatan (angka tangan)", () => {
  it("saving rate: 30jt masuk, 21jt keluar -> 0.300000 good", () => {
    const m = metricOf({}, "savingRate");
    expect(m.value).toBe("0.300000");
    expect(m.status).toBe("good");
    expect(m.inputs.map((i) => i.value)).toEqual(["30000000.0000", "21000000.0000", "9000000.0000", "3"]);
    expect(m.formula).toContain("Pemasukan");
  });

  it("saving rate: batas ambang tepat 20% good, 10% fair, di bawahnya attention", () => {
    expect(savingRateStatus(money("0.2"))).toBe("good");
    expect(savingRateStatus(money("0.199999"))).toBe("fair");
    expect(savingRateStatus(money("0.1"))).toBe("fair");
    expect(savingRateStatus(money("0.099999"))).toBe("attention");
  });

  it("saving rate negatif boleh; pemasukan 0 -> na", () => {
    const neg = metricOf({ income: money(10), expense: money(12) }, "savingRate");
    expect(neg.value).toBe("-0.200000");
    expect(neg.status).toBe("attention");
    const none = metricOf({ income: money(0), expense: money(5) }, "savingRate");
    expect(none.value).toBeNull();
    expect(none.status).toBe("na");
  });

  it("dana darurat: 42jt / (21jt / 3 bulan) = 6.00 bulan good", () => {
    const m = metricOf({}, "emergencyFund");
    expect(m.value).toBe("6.00");
    expect(m.status).toBe("good");
    expect(m.unit).toBe("months");
    expect(m.inputs.find((i) => i.label === "Kekurangan dari target")!.value).toBe("0.0000");
    expect(m.thresholds).toContain("6 bulan");
  });

  it("dana darurat: kekurangan = target x rata-rata - saldo; ambang 3.00 fair, di bawah attention", () => {
    const m = metricOf({ liquid: money(21_000_000) }, "emergencyFund");
    expect(m.value).toBe("3.00");
    expect(m.status).toBe("fair");
    expect(m.inputs.find((i) => i.label === "Kekurangan dari target")!.value).toBe("21000000.0000");
    expect(metricOf({ liquid: money(20_000_000) }, "emergencyFund").status).toBe("attention");
    expect(emergencyFundStatus(money("5.99"), 6)).toBe("fair");
    expect(emergencyFundStatus(money("2.99"), 6)).toBe("attention");
  });

  it("dana darurat: saldo likuid negatif ditahan di 0; pengeluaran 0 atau n=0 -> na", () => {
    expect(metricOf({ liquid: money(-5_000_000) }, "emergencyFund").value).toBe("0.00");
    expect(metricOf({ expense: money(0) }, "emergencyFund").status).toBe("na");
    expect(metricOf({ n: 0 }, "emergencyFund").status).toBe("na");
  });

  it("n < 3: rata-rata pengeluaran memakai n sebenarnya", () => {
    const m1 = metricOf({ n: 1, expense: money(7_000_000), liquid: money(14_000_000) }, "emergencyFund");
    expect(m1.value).toBe("2.00");
    const m2 = metricOf({ n: 2, expense: money(14_000_000), liquid: money(14_000_000) }, "emergencyFund");
    expect(m2.value).toBe("2.00");
    expect(m2.note).toContain("2 bulan");
  });

  it("debt-to-asset: 20jt/100jt = 0.200000 good; batas 30% good, 50% fair, di atas attention", () => {
    const m = metricOf({}, "debtToAsset");
    expect(m.value).toBe("0.200000");
    expect(m.status).toBe("good");
    expect(debtToAssetStatus(money("0.3"))).toBe("good");
    expect(debtToAssetStatus(money("0.300001"))).toBe("fair");
    expect(debtToAssetStatus(money("0.5"))).toBe("fair");
    expect(debtToAssetStatus(money("0.500001"))).toBe("attention");
  });

  it("debt-to-asset: aset 0 & liabilitas 0 -> na; aset 0 & liabilitas > 0 -> attention, nilai null", () => {
    const na = metricOf({ assets: money(0), liabilities: money(0) }, "debtToAsset");
    expect(na.status).toBe("na");
    expect(na.value).toBeNull();
    const att = metricOf({ assets: money(0), liabilities: money(1_000_000) }, "debtToAsset");
    expect(att.status).toBe("attention");
    expect(att.value).toBeNull();
    expect(att.note).toContain("Aset 0");
  });

  it("rasio cicilan: 6jt/30jt = 0.200000 good; batas 30/40", () => {
    const m = metricOf({}, "debtService");
    expect(m.value).toBe("0.200000");
    expect(m.status).toBe("good");
    expect(debtServiceStatus(money("0.3"))).toBe("good");
    expect(debtServiceStatus(money("0.4"))).toBe("fair");
    expect(debtServiceStatus(money("0.400001"))).toBe("attention");
  });

  it("rasio cicilan: tanpa pembayaran -> 0% good; pemasukan 0 -> na", () => {
    const zero = metricOf({ debtPaid: money(0) }, "debtService");
    expect(zero.value).toBe("0.000000");
    expect(zero.status).toBe("good");
    expect(metricOf({ income: money(0) }, "debtService").status).toBe("na");
    expect(metricOf({}, "debtService").note).toContain("kartu kredit");
  });

  it("porsi investasi: 25jt/100jt = 0.250000 info; aset 0 -> na", () => {
    const m = metricOf({}, "investmentShare");
    expect(m.value).toBe("0.250000");
    expect(m.status).toBe("info");
    expect(m.thresholds).toBeNull();
    expect(metricOf({ assets: money(0) }, "investmentShare").status).toBe("na");
  });

  it("lima metrik berurutan dan tanpa skor gabungan", () => {
    expect(buildHealthMetrics(base).map((m) => m.key)).toEqual([
      "savingRate",
      "emergencyFund",
      "debtToAsset",
      "debtService",
      "investmentShare",
    ]);
  });

  it("tanpa data sama sekali: tidak melempar, kecuali utang-ke-aset semuanya na", () => {
    const m = buildHealthMetrics({ ...base, n: 0, income: money(0), expense: money(0), liquid: money(0), assets: money(0), liabilities: money(0), investment: money(0), debtPaid: money(0) });
    expect(m.every((x) => x.status === "na")).toBe(true);
  });
});

describe("delta", () => {
  it("moneyDelta: change = (cur - prev) / |prev|; prev 0 -> null", () => {
    expect(moneyDelta(money(150), money(100))).toEqual({ current: "150.0000", previous: "100.0000", diff: "50.0000", change: "0.500000" });
    expect(moneyDelta(money(-50), money(-100)).change).toBe("0.500000"); // penyebut |prev|
    expect(moneyDelta(money(10), money(0)).change).toBeNull();
  });

  it("ratioDelta: selisih poin, change null", () => {
    expect(ratioDelta(money("0.3"), money("0.2"))).toEqual({ current: "0.300000", previous: "0.200000", diff: "0.100000", change: null });
    expect(ratioDelta(money("0.3"), null).diff).toBeNull();
  });
});

describe("comparisonRanges", () => {
  it("bulan berjalan: pembanding dipotong ke hari yang sama", () => {
    const r = comparisonRanges(ym("2026-12"), d("2026-12-13"));
    expect(r.mom).toEqual({ current: { start: "2026-12-01", end: "2026-12-13" }, previous: { start: "2026-11-01", end: "2026-11-13" }, truncated: true });
    expect(r.yoy.previous).toEqual({ start: "2025-12-01", end: "2025-12-13" });
    expect(r.yoy.truncated).toBe(true);
    expect(r.ytd.current).toEqual({ start: "2026-01-01", end: "2026-12-13" });
    expect(r.ytd.previous).toEqual({ start: "2025-01-01", end: "2025-12-13" });
    expect(r.ytd.truncated).toBe(true);
  });

  it("bulan selesai: tidak dipotong; YTD sampai akhir bulan itu", () => {
    const r = comparisonRanges(ym("2026-03"), d("2026-12-14"));
    expect(r.mom.previous).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(r.mom.truncated).toBe(false);
    expect(r.yoy.previous).toEqual({ start: "2025-03-01", end: "2025-03-31" });
    expect(r.ytd.current).toEqual({ start: "2026-01-01", end: "2026-03-31" });
    expect(r.ytd.previous).toEqual({ start: "2025-01-01", end: "2025-03-31" });
    expect(r.ytd.truncated).toBe(false);
  });

  it("Januari: MoM ke Desember tahun lalu; Februari kabisat", () => {
    expect(comparisonRanges(ym("2026-01"), d("2026-12-14")).mom.previous).toEqual({ start: "2025-12-01", end: "2025-12-31" });
    const leap = comparisonRanges(ym("2024-02"), d("2026-12-14"));
    expect(leap.yoy.previous).toEqual({ start: "2023-02-01", end: "2023-02-28" });
    expect(leap.ytd.current.end).toBe("2024-02-29");
    expect(leap.ytd.previous.end).toBe("2023-02-28");
    expect(leap.mom.previous).toEqual({ start: "2024-01-01", end: "2024-01-31" });
  });

  it("29 Feb berjalan: YTD tahun lalu berakhir 28 Feb", () => {
    const r = comparisonRanges(ym("2028-02"), d("2028-02-29"));
    expect(r.ytd.previous.end).toBe("2027-02-28");
    expect(r.ytd.truncated).toBe(false);
  });
});

describe("comparePeriods dan kategori", () => {
  const rows = [
    flow("2026-11-05", "INCOME", 10_000_000, ["g", "Gaji"]),
    flow("2026-11-10", "EXPENSE", 2_000_000, ["m", "Makan"]),
    flow("2026-11-20", "EXPENSE", 500_000, ["t", "Transport"]),
    flow("2026-12-05", "INCOME", 12_000_000, ["g", "Gaji"]),
    flow("2026-12-07", "EXPENSE", 3_000_000, ["m", "Makan"]),
    flow("2026-12-08", "EXPENSE", 1_000_000, ["h", "Hiburan"]),
    flow("2026-12-09", "EXPENSE", -200_000, ["h", "Hiburan"]), // refund: pengeluaran berkurang
    flow("2025-12-02", "EXPENSE", 1_000_000, ["m", "Makan"]),
    flow("2025-12-03", "INCOME", 8_000_000, ["g", "Gaji"]),
  ];

  it("MoM: pemasukan, pengeluaran (refund mengurangi), net, saving rate", () => {
    const ranges = comparisonRanges(ym("2026-12"), d("2026-12-20"));
    const c = comparePeriods("mom", ranges.mom, rows);
    expect(c.current).toEqual({ income: "12000000.0000", expense: "3800000.0000", net: "8200000.0000", savingRate: "0.683333" });
    expect(c.previous.expense).toBe("2500000.0000"); // 1-20 Nov
    expect(c.expense.diff).toBe("1300000.0000");
    expect(c.expense.change).toBe("0.520000");
    expect(c.income.change).toBe("0.200000");
    expect(c.savingRate.diff).toBe("-0.066667");
    expect(c.truncated).toBe(true);
  });

  it("YoY pada bulan yang sama tahun lalu", () => {
    const c = comparePeriods("yoy", comparisonRanges(ym("2026-12"), d("2026-12-20")).yoy, rows);
    expect(c.previous.income).toBe("8000000.0000");
    expect(c.income.change).toBe("0.500000");
  });

  it("kategori: pemasukan dan pengeluaran, sisi tunggal muncul dengan 0, urut |diff MoM|", () => {
    const r = comparisonRanges(ym("2026-12"), d("2026-12-20"));
    const list = compareCategories(
      categoryTotals(rows, r.mom.current),
      categoryTotals(rows, r.mom.previous),
      categoryTotals(rows, r.yoy.previous),
    );
    expect(list.map((x) => `${x.kind}:${x.name}`)).toEqual([
      "INCOME:Gaji", // +2jt
      "EXPENSE:Makan", // +1jt
      "EXPENSE:Hiburan", // +0.8jt (baru, tidak ada sebelumnya)
      "EXPENSE:Transport", // -0.5jt (hanya periode sebelumnya)
    ]);
    const hiburan = list.find((x) => x.name === "Hiburan")!;
    expect(hiburan).toMatchObject({ current: "800000.0000", previous: "0.0000", diffMoM: "800000.0000", changeMoM: null, changeYoY: null });
    const makan = list.find((x) => x.name === "Makan")!;
    expect(makan.changeMoM).toBe("0.500000");
    expect(makan.sameMonthLastYear).toBe("1000000.0000");
    expect(makan.changeYoY).toBe("2.000000");
    const transport = list.find((x) => x.name === "Transport")!;
    expect(transport).toMatchObject({ current: "0.0000", previous: "500000.0000", diffMoM: "-500000.0000", changeMoM: "-1.000000" });
  });

  it("kategori tanpa nama/id -> Tanpa kategori", () => {
    const list = compareCategories(
      categoryTotals([flow("2026-12-01", "EXPENSE", 100, [null, null])], { start: d("2026-12-01"), end: d("2026-12-31") }),
      new Map(),
      new Map(),
    );
    expect(list[0]).toMatchObject({ categoryId: null, name: "Tanpa kategori", kind: "EXPENSE", current: "100.0000" });
  });
});

describe("tabel tahunan dan total bulanan", () => {
  it("12 bulan + total, bulan kosong 0 dan saving rate null", () => {
    const t = buildYearTable(
      [flow("2026-01-05", "INCOME", 100), flow("2026-01-06", "EXPENSE", 40), flow("2026-03-01", "EXPENSE", 10), flow("2025-12-31", "INCOME", 999)],
      2026,
    );
    expect(t.months).toHaveLength(12);
    expect(t.months[0]).toEqual({ month: "2026-01", income: "100.0000", expense: "40.0000", net: "60.0000", savingRate: "0.600000" });
    expect(t.months[1]).toEqual({ month: "2026-02", income: "0.0000", expense: "0.0000", net: "0.0000", savingRate: null });
    expect(t.months[2]!.savingRate).toBeNull(); // pemasukan 0, pengeluaran 10
    expect(t.total).toEqual({ income: "100.0000", expense: "50.0000", net: "50.0000", savingRate: "0.500000" });
  });

  it("monthlyTotals mengabaikan bulan di luar daftar", () => {
    const m = monthlyTotals([flow("2026-01-05", "INCOME", 100), flow("2026-02-05", "INCOME", 7)], [ym("2026-01")]);
    expect([...m.keys()]).toEqual(["2026-01"]);
    expect(m.get(ym("2026-01"))!.income.toString()).toBe("100");
  });
});
