import { describe, expect, it } from "vitest";
import { zMonth } from "@/server/lib/schemas";
import { addMonthsKey, dateOnly, isYearMonth, monthKey, monthRange, monthsBetween, monthStart, yearMonth } from "./dates";

describe("bulan kalender (YYYY-MM)", () => {
  it("isYearMonth: bulan valid dan tidak valid", () => {
    expect(isYearMonth("2026-01")).toBe(true);
    expect(isYearMonth("2026-12")).toBe(true);
    for (const bad of ["2026-00", "2026-13", "2026-1", "26-01", "2026-01-01", "", "abcd-ef", "1899-12", " 2026-01"]) {
      expect(isYearMonth(bad), bad).toBe(false);
    }
    expect(() => yearMonth("2026-13")).toThrow(TypeError);
  });

  it("monthKey dan monthStart", () => {
    expect(monthKey(dateOnly("2026-03-17"))).toBe("2026-03");
    expect(monthStart(yearMonth("2026-03"))).toBe("2026-03-01");
  });

  it("monthRange: akhir bulan termasuk Februari kabisat", () => {
    expect(monthRange(yearMonth("2026-02"))).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(monthRange(yearMonth("2024-02"))).toEqual({ start: "2024-02-01", end: "2024-02-29" });
    expect(monthRange(yearMonth("2026-12"))).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(monthRange(yearMonth("2026-04")).end).toBe("2026-04-30");
  });

  it("addMonthsKey dan monthsBetween melewati batas tahun", () => {
    expect(addMonthsKey(yearMonth("2026-01"), -1)).toBe("2025-12");
    expect(addMonthsKey(yearMonth("2026-11"), 3)).toBe("2027-02");
    expect(monthsBetween(yearMonth("2025-11"), yearMonth("2026-02"))).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(monthsBetween(yearMonth("2026-03"), yearMonth("2026-01"))).toEqual([]);
  });

  it("zMonth: menerima YYYY-MM, menolak lainnya", () => {
    expect(zMonth.parse(" 2026-02 ")).toBe("2026-02");
    expect(zMonth.safeParse("2026-13").success).toBe(false);
    expect(zMonth.safeParse("2026-02-01").success).toBe(false);
    expect(zMonth.safeParse("Feb 2026").success).toBe(false);
  });
});
