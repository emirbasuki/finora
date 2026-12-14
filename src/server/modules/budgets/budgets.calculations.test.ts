import { describe, expect, it } from "vitest";
import { dateOnly as d } from "@/lib/dates";
import { money } from "@/lib/money";
import { adjacentPeriods, budgetPeriodAt, budgetStatus, expandCategories, type BudgetDef } from "./budgets.calculations";
import { budgetInputSchema } from "./budgets.schema";

const def = (r: Partial<BudgetDef> & Pick<BudgetDef, "periodType" | "startDate">): BudgetDef => ({
  endDate: null,
  isRepeating: true,
  ...r,
});

describe("budgetPeriodAt WEEKLY", () => {
  // 2026-01-07 adalah hari Rabu: periode Rabu–Selasa.
  const weekly = def({ periodType: "WEEKLY", startDate: d("2026-01-07") });

  it("berjangkar ke hari start (Rabu)", () => {
    expect(budgetPeriodAt(weekly, d("2026-01-07"))).toEqual({ start: "2026-01-07", end: "2026-01-13", phase: "ACTIVE" });
    expect(budgetPeriodAt(weekly, d("2026-01-13")).start).toBe("2026-01-07");
    expect(budgetPeriodAt(weekly, d("2026-01-14"))).toEqual({ start: "2026-01-14", end: "2026-01-20", phase: "ACTIVE" });
    expect(budgetPeriodAt(weekly, d("2026-12-13"))).toEqual({ start: "2026-12-09", end: "2026-12-15", phase: "ACTIVE" });
  });

  it("sebelum start: periode pertama, UPCOMING", () => {
    expect(budgetPeriodAt(weekly, d("2025-12-01"))).toEqual({ start: "2026-01-07", end: "2026-01-13", phase: "UPCOMING" });
  });

  it("tidak berulang: hanya satu periode, setelahnya ENDED", () => {
    const once = { ...weekly, isRepeating: false };
    expect(budgetPeriodAt(once, d("2026-01-10")).phase).toBe("ACTIVE");
    expect(budgetPeriodAt(once, d("2026-01-14"))).toEqual({ start: "2026-01-07", end: "2026-01-13", phase: "ENDED" });
  });
});

describe("budgetPeriodAt MONTHLY", () => {
  it("start tanggal 1: bulan kalender", () => {
    const m = def({ periodType: "MONTHLY", startDate: d("2026-01-01") });
    expect(budgetPeriodAt(m, d("2026-02-28"))).toEqual({ start: "2026-02-01", end: "2026-02-28", phase: "ACTIVE" });
    expect(budgetPeriodAt(m, d("2028-02-29"))).toEqual({ start: "2028-02-01", end: "2028-02-29", phase: "ACTIVE" });
  });

  it("start tanggal 25: 25 s.d. 24 bulan berikutnya, melewati pergantian tahun", () => {
    const m = def({ periodType: "MONTHLY", startDate: d("2026-01-25") });
    expect(budgetPeriodAt(m, d("2026-02-24"))).toEqual({ start: "2026-01-25", end: "2026-02-24", phase: "ACTIVE" });
    expect(budgetPeriodAt(m, d("2026-02-25")).start).toBe("2026-02-25");
    expect(budgetPeriodAt(m, d("2026-12-31"))).toEqual({ start: "2026-12-25", end: "2027-01-24", phase: "ACTIVE" });
    expect(budgetPeriodAt(m, d("2027-01-10"))).toEqual({ start: "2026-12-25", end: "2027-01-24", phase: "ACTIVE" });
  });

  it("UPCOMING sebelum start", () => {
    const m = def({ periodType: "MONTHLY", startDate: d("2026-03-25") });
    expect(budgetPeriodAt(m, d("2026-03-01"))).toEqual({ start: "2026-03-25", end: "2026-04-24", phase: "UPCOMING" });
  });

  it("ENDED: periode terakhir dipotong di endDate", () => {
    const m = def({ periodType: "MONTHLY", startDate: d("2026-01-01"), endDate: d("2026-03-15") });
    expect(budgetPeriodAt(m, d("2026-03-10"))).toEqual({ start: "2026-03-01", end: "2026-03-15", phase: "ACTIVE" });
    expect(budgetPeriodAt(m, d("2026-06-01"))).toEqual({ start: "2026-03-01", end: "2026-03-15", phase: "ENDED" });
  });

  it("tidak berulang: satu periode sejak start", () => {
    const m = def({ periodType: "MONTHLY", startDate: d("2026-01-10"), isRepeating: false });
    expect(budgetPeriodAt(m, d("2026-02-09"))).toEqual({ start: "2026-01-10", end: "2026-02-09", phase: "ACTIVE" });
    expect(budgetPeriodAt(m, d("2026-02-10")).phase).toBe("ENDED");
  });
});

describe("budgetPeriodAt CUSTOM", () => {
  const custom = def({ periodType: "CUSTOM", startDate: d("2026-05-01"), endDate: d("2026-05-20"), isRepeating: true });
  it("selalu satu periode [start, end] walau isRepeating true", () => {
    expect(budgetPeriodAt(custom, d("2026-05-10"))).toEqual({ start: "2026-05-01", end: "2026-05-20", phase: "ACTIVE" });
    expect(budgetPeriodAt(custom, d("2026-04-01")).phase).toBe("UPCOMING");
    expect(budgetPeriodAt(custom, d("2026-05-21"))).toEqual({ start: "2026-05-01", end: "2026-05-20", phase: "ENDED" });
  });
});

describe("adjacentPeriods", () => {
  it("navigasi hanya untuk budget berulang dan dalam batas start/end", () => {
    const m = def({ periodType: "MONTHLY", startDate: d("2026-01-01"), endDate: d("2026-03-31") });
    expect(adjacentPeriods(m, { start: d("2026-01-01"), end: d("2026-01-31") })).toEqual({ prev: null, next: "2026-02-01" });
    expect(adjacentPeriods(m, { start: d("2026-03-01"), end: d("2026-03-31") })).toEqual({ prev: "2026-02-28", next: null });
    expect(adjacentPeriods({ ...m, periodType: "CUSTOM" }, { start: d("2026-01-01"), end: d("2026-03-31") })).toEqual({
      prev: null,
      next: null,
    });
  });
});

describe("budgetStatus", () => {
  const status = (spent: string, limit = "10000", pct = 80) => budgetStatus(money(spent), money(limit), pct).status;
  it("ambang 80%: 0.7999 OK, 0.80 WARNING, 1.00 WARNING, 1.0001 EXCEEDED", () => {
    expect(status("7999")).toBe("OK");
    expect(status("8000")).toBe("WARNING");
    expect(status("10000")).toBe("WARNING");
    expect(status("10001")).toBe("EXCEEDED");
  });
  it("ratio dihitung presisi desimal", () => {
    expect(budgetStatus(money("7999"), money("10000"), 80).ratio.toString()).toBe("0.7999");
  });
  it("terpakai negatif (refund) tetap OK; batas 0 tidak error", () => {
    expect(status("-500")).toBe("OK");
    expect(budgetStatus(money("5"), money("0"), 80).status).toBe("OK");
  });
});

describe("expandCategories", () => {
  const tree = [
    { id: "p1", parentId: null },
    { id: "c1", parentId: "p1" },
    { id: "c2", parentId: "p1" },
    { id: "p2", parentId: null },
  ];
  it("induk mencakup anaknya; anak/induk tanpa anak hanya dirinya", () => {
    const map = expandCategories(["p1", "p2", "c1"], tree);
    expect(map.get("p1")).toEqual(["p1", "c1", "c2"]);
    expect(map.get("p2")).toEqual(["p2"]);
    expect(map.get("c1")).toEqual(["c1"]);
  });
});

describe("budgetInputSchema", () => {
  const cat = "11111111-1111-4111-8111-111111111111";
  const cat2 = "22222222-2222-4222-8222-222222222222";
  const base = {
    name: "Bulanan",
    periodType: "MONTHLY",
    startDate: "2026-01-01",
    amount: "3000000",
    categories: [{ categoryId: cat }],
  };

  it("menerima input valid dengan default", () => {
    const r = budgetInputSchema.parse(base);
    expect(r.isRepeating).toBe(true);
    expect(r.endDate).toBeNull();
    expect(r.categories[0]!.amount).toBeNull();
  });
  it("CUSTOM wajib endDate dan dipaksa tidak berulang", () => {
    expect(budgetInputSchema.safeParse({ ...base, periodType: "CUSTOM" }).success).toBe(false);
    const r = budgetInputSchema.parse({ ...base, periodType: "CUSTOM", endDate: "2026-01-31" });
    expect(r.isRepeating).toBe(false);
  });
  it("MONTHLY tanggal mulai > 28 ditolak; WEEKLY boleh", () => {
    expect(budgetInputSchema.safeParse({ ...base, startDate: "2026-01-29" }).success).toBe(false);
    expect(budgetInputSchema.safeParse({ ...base, periodType: "WEEKLY", startDate: "2026-01-29" }).success).toBe(true);
  });
  it("menolak endDate sebelum startDate, kategori kosong/dobel, nominal nol, ambang di luar 1–100", () => {
    expect(budgetInputSchema.safeParse({ ...base, endDate: "2025-12-31" }).success).toBe(false);
    expect(budgetInputSchema.safeParse({ ...base, categories: [] }).success).toBe(false);
    expect(budgetInputSchema.safeParse({ ...base, categories: [{ categoryId: cat }, { categoryId: cat }] }).success).toBe(false);
    expect(budgetInputSchema.safeParse({ ...base, categories: [{ categoryId: cat }, { categoryId: cat2 }] }).success).toBe(true);
    expect(budgetInputSchema.safeParse({ ...base, amount: "0" }).success).toBe(false);
    expect(budgetInputSchema.safeParse({ ...base, alertThresholdPct: 0 }).success).toBe(false);
    expect(budgetInputSchema.safeParse({ ...base, alertThresholdPct: 101 }).success).toBe(false);
    expect(budgetInputSchema.safeParse({ ...base, alertThresholdPct: 100 }).success).toBe(true);
  });
});
