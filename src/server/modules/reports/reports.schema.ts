import { z } from "zod";
import { zDateOnly, zMonth } from "@/server/lib/schemas";

/** Batas jumlah bulan: laporan Excel dan dataset Power Query. */
export const EXCEL_MAX_MONTHS = 36;
export const POWER_QUERY_MAX_MONTHS = 120;
/** Default rentang bila from/to tidak diisi: 12 bulan berakhir di bulan ini. */
export const DEFAULT_REPORT_MONTHS = 12;
/** Rentang tanggal maksimal dataset transaksi (±10 tahun). */
export const TRANSACTIONS_MAX_DAYS = 3660;
export const TRANSACTIONS_MAX_LIMIT = 5000;
export const TRANSACTIONS_DEFAULT_LIMIT = 1000;

/** ?from=YYYY-MM&to=YYYY-MM (Excel dan dataset bulanan Power Query). Batas rentang dicek di service (400). */
export const monthRangeQuery = z.object({ from: zMonth.optional(), to: zMonth.optional() });
export type MonthRangeQuery = z.infer<typeof monthRangeQuery>;

/** ?month=YYYY-MM (PDF). */
export const pdfQuery = z.object({ month: zMonth.optional() });
export type PdfQuery = z.infer<typeof pdfQuery>;

/** ?from=&to= (tanggal), ?cursor=, ?limit=1..5000. Batas rentang dicek di service (400). */
export const transactionsQuery = z.object({
  from: zDateOnly.optional(),
  to: zDateOnly.optional(),
  cursor: z.string().trim().min(1).max(300).optional(),
  limit: z.coerce.number().int().min(1).max(TRANSACTIONS_MAX_LIMIT).default(TRANSACTIONS_DEFAULT_LIMIT),
});
export type TransactionsQuery = z.infer<typeof transactionsQuery>;
