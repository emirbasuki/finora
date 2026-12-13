import { describe, expect, it } from "vitest";
import {
  addDays,
  addMonths,
  addYears,
  compareDates,
  customRange,
  dateOnly,
  diffInDays,
  endOfMonth,
  endOfWeek,
  endOfYear,
  formatDate,
  fromDbDate,
  getPresetRange,
  getPreviousPresetRange,
  isDateOnly,
  monthsUntilCeil,
  PERIOD_PRESETS,
  startOfMonth,
  startOfWeek,
  startOfYear,
  toDbDate,
  today,
  type DateOnly,
} from "./dates";

const d = (s: string) => dateOnly(s);

describe("isDateOnly / dateOnly", () => {
  it("menerima tanggal valid termasuk 29 Feb tahun kabisat", () => {
    expect(isDateOnly("2026-12-13")).toBe(true);
    expect(isDateOnly("2028-02-29")).toBe(true);
    expect(isDateOnly("2000-02-29")).toBe(true);
    expect(isDateOnly("2026-01-31")).toBe(true);
  });
  it("menolak tanggal mustahil", () => {
    for (const bad of ["2026-02-30", "2026-13-01", "2026-00-10", "2026-04-31", "2027-02-29", "1900-02-29", "2026-01-00"]) {
      expect(isDateOnly(bad), bad).toBe(false);
    }
  });
  it("menolak format salah", () => {
    for (const bad of ["", "2026-1-1", "26-01-01", "2026/01/01", "2026-01-01T00:00:00Z", " 2026-01-01", "abcd-ef-gh"]) {
      expect(isDateOnly(bad), bad).toBe(false);
    }
  });
  it("dateOnly melempar TypeError untuk input tidak valid", () => {
    expect(() => dateOnly("2026-02-30")).toThrow(TypeError);
    expect(dateOnly("2026-02-28")).toBe("2026-02-28");
  });
});

describe("today()", () => {
  it("default Asia/Jakarta: 17:30Z sudah hari berikutnya", () => {
    const now = new Date("2026-12-13T17:30:00Z");
    expect(today(undefined, now)).toBe("2026-12-14");
    expect(today("Asia/Jakarta", now)).toBe("2026-12-14");
  });
  it("tepat sebelum tengah malam Jakarta masih hari yang sama", () => {
    expect(today("Asia/Jakarta", new Date("2026-12-13T16:59:59Z"))).toBe("2026-12-13");
    expect(today("Asia/Jakarta", new Date("2026-12-13T17:00:00Z"))).toBe("2026-12-14");
  });
  it("zona waktu lain", () => {
    const now = new Date("2026-12-13T17:30:00Z");
    expect(today("UTC", now)).toBe("2026-12-13");
    expect(today("America/Los_Angeles", now)).toBe("2026-12-13");
    expect(today("Pacific/Auckland", now)).toBe("2026-12-14");
    expect(today("Asia/Jayapura", new Date("2026-12-13T15:00:00Z"))).toBe("2026-12-14"); // WIT UTC+9
    expect(today("Asia/Jakarta", new Date("2026-12-13T15:00:00Z"))).toBe("2026-12-13");
  });
  it("pergantian tahun", () => {
    expect(today("Asia/Jakarta", new Date("2026-12-31T17:00:00Z"))).toBe("2027-01-01");
  });
  it("zona waktu tidak valid melempar error", () => {
    expect(() => today("Bukan/Zona", new Date())).toThrow(RangeError);
  });
});

describe("addDays / addMonths / addYears", () => {
  it("addDays melintasi bulan dan tahun", () => {
    expect(addDays(d("2026-12-31"), 1)).toBe("2027-01-01");
    expect(addDays(d("2026-03-01"), -1)).toBe("2026-02-28");
    expect(addDays(d("2028-03-01"), -1)).toBe("2028-02-29");
    expect(addDays(d("2026-12-13"), 0)).toBe("2026-12-13");
  });
  it("addMonths memangkas ke akhir bulan", () => {
    expect(addMonths(d("2026-01-31"), 1)).toBe("2026-02-28");
    expect(addMonths(d("2028-01-31"), 1)).toBe("2028-02-29");
    expect(addMonths(d("2028-02-29"), 12)).toBe("2029-02-28");
    expect(addMonths(d("2026-03-31"), -1)).toBe("2026-02-28");
    expect(addMonths(d("2026-08-31"), 1)).toBe("2026-09-30");
  });
  it("addMonths melintasi tahun", () => {
    expect(addMonths(d("2026-11-15"), 3)).toBe("2027-02-15");
    expect(addMonths(d("2026-01-15"), -1)).toBe("2025-12-15");
    expect(addMonths(d("2026-01-15"), -13)).toBe("2024-12-15");
    expect(addMonths(d("2026-05-10"), 0)).toBe("2026-05-10");
  });
  it("addYears", () => {
    expect(addYears(d("2028-02-29"), 1)).toBe("2029-02-28");
    expect(addYears(d("2028-02-29"), 4)).toBe("2032-02-29");
    expect(addYears(d("2026-06-15"), -1)).toBe("2025-06-15");
  });
});

describe("awal/akhir periode", () => {
  it("startOfWeek = Senin", () => {
    expect(startOfWeek(d("2026-12-14"))).toBe("2026-12-14"); // Senin
    expect(startOfWeek(d("2026-12-16"))).toBe("2026-12-14"); // Rabu
    expect(startOfWeek(d("2026-12-20"))).toBe("2026-12-14"); // Minggu -> Senin sebelumnya
    expect(startOfWeek(d("2026-12-13"))).toBe("2026-12-07"); // Minggu
  });
  it("startOfWeek melintasi batas tahun", () => {
    expect(startOfWeek(d("2027-01-01"))).toBe("2026-12-28"); // Jumat
  });
  it("endOfWeek = Minggu", () => {
    expect(endOfWeek(d("2026-12-16"))).toBe("2026-12-20");
    expect(endOfWeek(d("2026-12-20"))).toBe("2026-12-20");
    expect(endOfWeek(d("2026-12-28"))).toBe("2027-01-03");
  });
  it("startOfMonth / endOfMonth", () => {
    expect(startOfMonth(d("2026-12-13"))).toBe("2026-12-01");
    expect(endOfMonth(d("2026-12-13"))).toBe("2026-12-31");
    expect(endOfMonth(d("2026-02-10"))).toBe("2026-02-28");
    expect(endOfMonth(d("2028-02-10"))).toBe("2028-02-29");
    expect(endOfMonth(d("2026-04-30"))).toBe("2026-04-30");
    expect(endOfMonth(d("2026-01-31"))).toBe("2026-01-31");
  });
  it("startOfYear / endOfYear", () => {
    expect(startOfYear(d("2026-06-15"))).toBe("2026-01-01");
    expect(endOfYear(d("2026-06-15"))).toBe("2026-12-31");
  });
});

describe("compareDates / diffInDays", () => {
  it("compareDates", () => {
    expect(compareDates(d("2026-01-01"), d("2026-01-02"))).toBe(-1);
    expect(compareDates(d("2026-01-02"), d("2026-01-01"))).toBe(1);
    expect(compareDates(d("2026-01-01"), d("2026-01-01"))).toBe(0);
  });
  it("diffInDays", () => {
    expect(diffInDays(d("2026-12-13"), d("2026-12-13"))).toBe(0);
    expect(diffInDays(d("2026-12-13"), d("2026-12-20"))).toBe(7);
    expect(diffInDays(d("2026-12-20"), d("2026-12-13"))).toBe(-7);
    expect(diffInDays(d("2026-01-01"), d("2027-01-01"))).toBe(365);
    expect(diffInDays(d("2028-01-01"), d("2029-01-01"))).toBe(366);
  });
});

describe("monthsUntilCeil", () => {
  it("tanggal sama -> 1", () => {
    expect(monthsUntilCeil(d("2026-12-13"), d("2026-12-13"))).toBe(1);
  });
  it("sudah lewat -> 0", () => {
    expect(monthsUntilCeil(d("2026-12-13"), d("2026-12-12"))).toBe(0);
    expect(monthsUntilCeil(d("2026-12-13"), d("2025-01-01"))).toBe(0);
  });
  it("dibulatkan ke atas", () => {
    expect(monthsUntilCeil(d("2026-12-13"), d("2027-01-13"))).toBe(1);
    expect(monthsUntilCeil(d("2026-12-13"), d("2027-01-14"))).toBe(2);
    expect(monthsUntilCeil(d("2026-12-13"), d("2026-12-14"))).toBe(1);
    expect(monthsUntilCeil(d("2026-12-13"), d("2027-12-13"))).toBe(12);
    expect(monthsUntilCeil(d("2026-12-13"), d("2027-12-14"))).toBe(13);
  });
  it("tanggal akhir bulan dipangkas", () => {
    expect(monthsUntilCeil(d("2026-01-31"), d("2026-02-28"))).toBe(1);
    expect(monthsUntilCeil(d("2026-01-31"), d("2026-03-01"))).toBe(2);
  });
});

describe("preset periode", () => {
  const ref = d("2026-12-16"); // Rabu
  it("getPresetRange untuk keempat preset", () => {
    expect(getPresetRange("today", ref)).toEqual({ start: "2026-12-16", end: "2026-12-16" });
    expect(getPresetRange("this_week", ref)).toEqual({ start: "2026-12-14", end: "2026-12-20" });
    expect(getPresetRange("this_month", ref)).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(getPresetRange("this_year", ref)).toEqual({ start: "2026-01-01", end: "2026-12-31" });
  });
  it("getPreviousPresetRange untuk keempat preset", () => {
    expect(getPreviousPresetRange("today", ref)).toEqual({ start: "2026-12-15", end: "2026-12-15" });
    expect(getPreviousPresetRange("this_week", ref)).toEqual({ start: "2026-12-07", end: "2026-12-13" });
    expect(getPreviousPresetRange("this_month", ref)).toEqual({ start: "2026-11-01", end: "2026-11-30" });
    expect(getPreviousPresetRange("this_year", ref)).toEqual({ start: "2025-01-01", end: "2025-12-31" });
  });
  it("Januari -> Desember tahun sebelumnya", () => {
    const jan = d("2027-01-05");
    expect(getPreviousPresetRange("this_month", jan)).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(getPreviousPresetRange("today", d("2027-01-01"))).toEqual({ start: "2026-12-31", end: "2026-12-31" });
    expect(getPreviousPresetRange("this_week", jan)).toEqual({ start: "2026-12-28", end: "2027-01-03" });
  });
  it("Maret -> Februari kabisat dan non-kabisat", () => {
    expect(getPreviousPresetRange("this_month", d("2028-03-31"))).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(getPreviousPresetRange("this_month", d("2026-03-31"))).toEqual({ start: "2026-02-01", end: "2026-02-28" });
  });
  it("rentang selalu inklusif dan start <= ref <= end", () => {
    for (const p of PERIOD_PRESETS) {
      const r = getPresetRange(p, ref);
      expect(compareDates(r.start, ref)).toBeLessThanOrEqual(0);
      expect(compareDates(r.end, ref)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("customRange", () => {
  it("menerima start <= end", () => {
    expect(customRange("2026-12-01", "2026-12-31")).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(customRange("2026-12-01", "2026-12-01")).toEqual({ start: "2026-12-01", end: "2026-12-01" });
  });
  it("menolak start > end", () => {
    expect(() => customRange("2026-12-02", "2026-12-01")).toThrow(RangeError);
  });
  it("menolak tanggal tidak valid", () => {
    expect(() => customRange("2026-02-30", "2026-03-01")).toThrow(TypeError);
    expect(() => customRange("2026-02-01", "nope")).toThrow(TypeError);
  });
});

describe("toDbDate / fromDbDate", () => {
  it("round-trip", () => {
    for (const s of ["2026-12-13", "2028-02-29", "2026-01-01", "1999-12-31"]) {
      const date = toDbDate(d(s));
      expect(date.toISOString()).toBe(`${s}T00:00:00.000Z`);
      expect(fromDbDate(date)).toBe(s);
    }
  });
  it("tidak terpengaruh jam pada Date (hanya bagian UTC)", () => {
    expect(fromDbDate(new Date("2026-12-13T23:59:59.999Z"))).toBe("2026-12-13");
  });
});

describe("formatDate", () => {
  it("format id-ID tidak bergeser oleh zona waktu", () => {
    const out = formatDate(d("2026-12-13"));
    expect(out).toContain("13");
    expect(out).toContain("2026");
    expect(formatDate(d("2026-12-13"), "id-ID", "long")).toContain("Desember");
    expect(formatDate(d("2026-01-01") as DateOnly)).toContain("1");
  });
});

describe("batas rentang tahun", () => {
  it("isDateOnly menolak tahun di luar 1900–9999", () => {
    expect(isDateOnly("1899-12-31")).toBe(false);
    expect(isDateOnly("1900-01-01")).toBe(true);
    expect(isDateOnly("9999-12-31")).toBe(true);
  });
  it("aritmetika yang melewati tahun 9999 melempar error, bukan menghasilkan format rusak", () => {
    expect(() => addYears(d("9999-06-01"), 1)).toThrow(RangeError);
    expect(() => addDays(d("9999-12-31"), 1)).toThrow(RangeError);
  });
});
