import { z } from "zod";
import { zCurrency, zDateOnly, zFxRate } from "@/server/lib/schemas";

/** 1 {currency} = {rate} mata uang dasar user, pada tanggal {date}. Upsert per (currency, date). */
export const upsertFxRateSchema = z.object({
  currency: zCurrency,
  date: zDateOnly,
  rate: zFxRate,
});
export type UpsertFxRateInput = z.infer<typeof upsertFxRateSchema>;
