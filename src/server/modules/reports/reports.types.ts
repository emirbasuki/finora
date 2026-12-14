/**
 * Tipe laporan. Bebas dari kode server agar aman dipakai di klien.
 * Aturan angka sama dengan analitik: uang = string 4 desimal, rasio = string 6 desimal.
 */
import type { DateOnly, YearMonth } from "@/lib/dates";
import type {
  CategoryMonthlyRow,
  MonthlySeriesRow,
  NetWorthHistoryPoint,
} from "@/server/modules/analytics/analytics.types";
import type { AnalyticsWithInsights } from "@/server/modules/insights/insights.types";

/** Satu baris per entry ledger (satu sisi transaksi), untuk sheet Transaksi dan dataset Power Query. */
export type ReportTransaction = {
  entryId: string;
  transactionId: string;
  date: DateOnly;
  type: string;
  source: string;
  description: string;
  account: string;
  accountType: string;
  category: string | null;
  parentCategory: string | null;
  currency: string;
  /** Bertanda: + masuk ke akun, - keluar dari akun (mata uang akun). */
  amount: string;
  /** Dalam mata uang dasar; null bila mata uang tanpa kurs. */
  amountBase: string | null;
};

export type TransactionsPage = {
  baseCurrency: string;
  items: ReportTransaction[];
  /** null = halaman terakhir. */
  nextCursor: string | null;
};

/** Satu sumber data untuk Excel dan PDF. */
export type ReportData = {
  generatedAt: Date;
  baseCurrency: string;
  from: YearMonth;
  to: YearMonth;
  /** Analitik + insight untuk bulan `to`. */
  analytics: AnalyticsWithInsights;
  monthly: MonthlySeriesRow[];
  categories: CategoryMonthlyRow[];
  netWorth: NetWorthHistoryPoint[];
  /** null = tidak disertakan (tanpa scope transactions:read, atau PDF). */
  transactions: ReportTransaction[] | null;
  /** Gabungan mata uang tanpa kurs dari semua bagian. */
  missingRates: string[];
};

/** Dataset Power Query. */
export const POWER_QUERY_DATASETS = ["monthly", "categories", "net-worth", "transactions"] as const;
export type PowerQueryDataset = (typeof POWER_QUERY_DATASETS)[number];
