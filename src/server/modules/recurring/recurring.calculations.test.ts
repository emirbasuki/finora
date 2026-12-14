import { describe, expect, it } from "vitest";
import { dateOnly as d } from "@/lib/dates";
import {
  firstOccurrenceOnOrAfter,
  nextOccurrenceAfter,
  occurrenceAt,
  occurrencesBetween,
  type RecurrenceRule,
} from "./recurring.calculations";

const rule = (r: Partial<RecurrenceRule> & Pick<RecurrenceRule, "frequency" | "startDate">): RecurrenceRule => ({
  interval: 1,
  endDate: null,
  ...r,
});

describe("occurrenceAt", () => {
  it("harian dan mingguan dengan interval", () => {
    expect(occurrenceAt(rule({ frequency: "DAILY", interval: 3, startDate: d("2026-01-30") }), 2)).toBe("2026-02-05");
    expect(occurrenceAt(rule({ frequency: "WEEKLY", interval: 2, startDate: d("2026-01-05") }), 3)).toBe("2026-02-16");
  });

  it("bulanan berjangkar ke startDate: 31 Jan → 28 Feb → 31 Mar", () => {
    const r = rule({ frequency: "MONTHLY", startDate: d("2026-01-31") });
    expect([0, 1, 2, 3].map((k) => occurrenceAt(r, k))).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
  });

  it("tahunan: 29 Feb → 28 Feb di tahun biasa, kembali 29 Feb di kabisat", () => {
    const r = rule({ frequency: "YEARLY", startDate: d("2024-02-29") });
    expect([0, 1, 4].map((k) => occurrenceAt(r, k))).toEqual(["2024-02-29", "2025-02-28", "2028-02-29"]);
  });

  it("bulanan interval 3 (kuartalan)", () => {
    const r = rule({ frequency: "MONTHLY", interval: 3, startDate: d("2026-01-15") });
    expect([1, 2].map((k) => occurrenceAt(r, k))).toEqual(["2026-04-15", "2026-07-15"]);
  });
});

describe("firstOccurrenceOnOrAfter", () => {
  it("sebelum/pada startDate = startDate", () => {
    const r = rule({ frequency: "MONTHLY", startDate: d("2026-03-10") });
    expect(firstOccurrenceOnOrAfter(r, d("2026-01-01"))).toBe("2026-03-10");
    expect(firstOccurrenceOnOrAfter(r, d("2026-03-10"))).toBe("2026-03-10");
  });

  it("tepat di kejadian vs sehari setelahnya", () => {
    const r = rule({ frequency: "WEEKLY", startDate: d("2026-01-05") });
    expect(firstOccurrenceOnOrAfter(r, d("2026-01-19"))).toBe("2026-01-19");
    expect(firstOccurrenceOnOrAfter(r, d("2026-01-20"))).toBe("2026-01-26");
  });

  it("bulanan dengan clamp akhir bulan", () => {
    const r = rule({ frequency: "MONTHLY", startDate: d("2026-01-31") });
    expect(firstOccurrenceOnOrAfter(r, d("2026-02-10"))).toBe("2026-02-28");
    expect(firstOccurrenceOnOrAfter(r, d("2026-03-01"))).toBe("2026-03-31");
  });

  it("null bila kejadian pertama melewati endDate", () => {
    const r = rule({ frequency: "MONTHLY", startDate: d("2026-01-01"), endDate: d("2026-03-15") });
    expect(firstOccurrenceOnOrAfter(r, d("2026-03-02"))).toBeNull();
    expect(firstOccurrenceOnOrAfter(r, d("2026-03-01"))).toBe("2026-03-01");
  });
});

describe("nextOccurrenceAfter", () => {
  it("kejadian setelah tanggal (ketat), abaikan endDate", () => {
    const r = rule({ frequency: "MONTHLY", startDate: d("2026-01-31"), endDate: d("2026-02-01") });
    expect(nextOccurrenceAfter(r, d("2026-01-31"))).toBe("2026-02-28");
    expect(nextOccurrenceAfter(r, d("2026-02-28"))).toBe("2026-03-31");
  });

  it("harian", () => {
    expect(nextOccurrenceAfter(rule({ frequency: "DAILY", interval: 2, startDate: d("2026-01-01") }), d("2026-01-03"))).toBe("2026-01-05");
  });
});

describe("occurrencesBetween", () => {
  it("mingguan dalam rentang inklusif", () => {
    const r = rule({ frequency: "WEEKLY", startDate: d("2026-01-05") });
    expect(occurrencesBetween(r, d("2026-01-05"), d("2026-01-26"))).toEqual(["2026-01-05", "2026-01-12", "2026-01-19", "2026-01-26"]);
  });

  it("dipotong endDate", () => {
    const r = rule({ frequency: "MONTHLY", startDate: d("2026-01-10"), endDate: d("2026-03-10") });
    expect(occurrencesBetween(r, d("2026-01-01"), d("2026-12-31"))).toEqual(["2026-01-10", "2026-02-10", "2026-03-10"]);
  });

  it("dibatasi limit dan kosong bila rentang tanpa kejadian", () => {
    const r = rule({ frequency: "DAILY", startDate: d("2026-01-01") });
    expect(occurrencesBetween(r, d("2026-01-01"), d("2026-12-31"), 5)).toHaveLength(5);
    expect(occurrencesBetween(rule({ frequency: "YEARLY", startDate: d("2026-06-01") }), d("2026-07-01"), d("2026-12-31"))).toEqual([]);
  });

  it("limit bawaan 400", () => {
    const r = rule({ frequency: "DAILY", startDate: d("2020-01-01") });
    expect(occurrencesBetween(r, d("2020-01-01"), d("2026-01-01"))).toHaveLength(400);
  });
});
