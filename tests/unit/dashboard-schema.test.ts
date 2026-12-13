import { describe, expect, it } from "vitest";
import { addDays, type DateOnly } from "@/lib/dates";
import { dashboardQuery, MAX_CUSTOM_DAYS, resolveDashboardRange } from "@/server/modules/dashboard/dashboard.schema";

const d = (v: string) => v as DateOnly;

describe("dashboardQuery", () => {
  it("default period = this_month", () => {
    expect(dashboardQuery.parse({}).period).toBe("this_month");
  });

  it.each(["today", "this_week", "this_month", "this_year"])("preset %s diterima tanpa from/to", (period) => {
    expect(dashboardQuery.safeParse({ period }).success).toBe(true);
  });

  it("period tidak dikenal ditolak", () => {
    expect(dashboardQuery.safeParse({ period: "last_century" }).success).toBe(false);
  });

  it("custom butuh from dan to", () => {
    expect(dashboardQuery.safeParse({ period: "custom" }).success).toBe(false);
    expect(dashboardQuery.safeParse({ period: "custom", from: "2026-03-01" }).success).toBe(false);
    expect(dashboardQuery.safeParse({ period: "custom", to: "2026-03-01" }).success).toBe(false);
  });

  it("custom: from > to ditolak, from = to diterima", () => {
    expect(dashboardQuery.safeParse({ period: "custom", from: "2026-03-02", to: "2026-03-01" }).success).toBe(false);
    expect(dashboardQuery.safeParse({ period: "custom", from: "2026-03-01", to: "2026-03-01" }).success).toBe(true);
  });

  it("custom: format tanggal tidak valid ditolak", () => {
    expect(dashboardQuery.safeParse({ period: "custom", from: "2026-02-30", to: "2026-03-01" }).success).toBe(false);
    expect(dashboardQuery.safeParse({ period: "custom", from: "01/03/2026", to: "2026-03-01" }).success).toBe(false);
  });

  it("custom: batas tepat 3660 hari selisih diterima, 3661 ditolak", () => {
    const from = d("2010-01-01");
    expect(dashboardQuery.safeParse({ period: "custom", from, to: addDays(from, MAX_CUSTOM_DAYS) }).success).toBe(true);
    expect(dashboardQuery.safeParse({ period: "custom", from, to: addDays(from, MAX_CUSTOM_DAYS + 1) }).success).toBe(false);
  });

  it("from/to diabaikan untuk preset", () => {
    expect(dashboardQuery.safeParse({ period: "today", from: "2026-03-02", to: "2026-03-01" }).success).toBe(true);
  });
});

describe("resolveDashboardRange", () => {
  const ref = d("2026-03-18"); // Rabu

  it("preset: rentang dan periode sebelumnya", () => {
    const at = (period: string) => resolveDashboardRange(dashboardQuery.parse({ period }), ref);
    expect(at("today")).toEqual({ range: { start: "2026-03-18", end: "2026-03-18" }, previous: { start: "2026-03-17", end: "2026-03-17" } });
    expect(at("this_week")).toEqual({ range: { start: "2026-03-16", end: "2026-03-22" }, previous: { start: "2026-03-09", end: "2026-03-15" } });
    expect(at("this_month")).toEqual({ range: { start: "2026-03-01", end: "2026-03-31" }, previous: { start: "2026-02-01", end: "2026-02-28" } });
    expect(at("this_year")).toEqual({ range: { start: "2026-01-01", end: "2026-12-31" }, previous: { start: "2025-01-01", end: "2025-12-31" } });
  });

  it("custom: periode sebelumnya sama panjang dan menempel tepat sebelum from", () => {
    const q = dashboardQuery.parse({ period: "custom", from: "2026-03-10", to: "2026-03-19" }); // 10 hari
    expect(resolveDashboardRange(q, ref)).toEqual({
      range: { start: "2026-03-10", end: "2026-03-19" },
      previous: { start: "2026-02-28", end: "2026-03-09" },
    });
  });

  it("custom satu hari", () => {
    const q = dashboardQuery.parse({ period: "custom", from: "2026-03-10", to: "2026-03-10" });
    expect(resolveDashboardRange(q, ref).previous).toEqual({ start: "2026-03-09", end: "2026-03-09" });
  });

  it("custom melewati batas tahun kabisat", () => {
    const q = dashboardQuery.parse({ period: "custom", from: "2024-03-01", to: "2024-03-31" }); // 31 hari
    expect(resolveDashboardRange(q, ref).previous).toEqual({ start: "2024-01-30", end: "2024-02-29" });
  });
});
