import { z } from "zod";
import {
  addDays,
  diffInDays,
  getPresetRange,
  getPreviousPresetRange,
  PERIOD_PRESETS,
  type DateOnly,
  type DateRange,
} from "@/lib/dates";
import { zDateOnly } from "@/server/lib/schemas";

export const DASHBOARD_PERIODS = [...PERIOD_PRESETS, "custom"] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];

/** Rentang khusus maksimal ±10 tahun agar query & grafik tetap wajar. */
export const MAX_CUSTOM_DAYS = 3660;

export const dashboardQuery = z
  .object({
    period: z.enum(DASHBOARD_PERIODS).default("this_month"),
    from: zDateOnly.optional(),
    to: zDateOnly.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.period !== "custom") return;
    if (!v.from || !v.to) {
      ctx.addIssue({ code: "custom", path: ["from"], message: "Rentang khusus butuh tanggal mulai dan akhir" });
      return;
    }
    if (v.from > v.to) {
      ctx.addIssue({ code: "custom", path: ["to"], message: "Tanggal akhir harus setelah tanggal mulai" });
    } else if (diffInDays(v.from, v.to) > MAX_CUSTOM_DAYS) {
      ctx.addIssue({ code: "custom", path: ["to"], message: "Rentang maksimal 10 tahun" });
    }
  });
export type DashboardQuery = z.infer<typeof dashboardQuery>;

/** Rentang periode dan periode pembanding sebelumnya (panjang sama). */
export function resolveDashboardRange(q: DashboardQuery, ref: DateOnly): { range: DateRange; previous: DateRange } {
  if (q.period === "custom") {
    const range = { start: q.from!, end: q.to! };
    const length = diffInDays(range.start, range.end) + 1;
    const prevEnd = addDays(range.start, -1);
    return { range, previous: { start: addDays(prevEnd, -(length - 1)), end: prevEnd } };
  }
  return { range: getPresetRange(q.period, ref), previous: getPreviousPresetRange(q.period, ref) };
}

