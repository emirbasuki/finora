import { z } from "zod";
import { zMonth } from "@/server/lib/schemas";
import { NET_WORTH_RANGES, type NetWorthRange } from "./analytics.types";

/** GET /api/v1/analytics?month=YYYY-MM (default: bulan ini; tidak boleh melebihi bulan ini, dicek di service). */
export const analyticsQuery = z.object({ month: zMonth.optional() });
export type AnalyticsQuery = z.infer<typeof analyticsQuery>;

/** GET /api/v1/analytics/net-worth?range=1y|3y|5y|10y */
export const netWorthQuery = z.object({ range: z.enum(NET_WORTH_RANGES).default("1y") });
export type NetWorthQuery = z.infer<typeof netWorthQuery>;

/** Jumlah bulan (= jumlah titik) per pilihan rentang. */
export const NET_WORTH_RANGE_MONTHS: Record<NetWorthRange, number> = { "1y": 12, "3y": 36, "5y": 60, "10y": 120 };
