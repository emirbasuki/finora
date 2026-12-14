/**
 * Tipe data dashboard. Dipisah dari dashboard.service.ts (yang `server-only`) agar komponen
 * klien bisa memakainya tanpa bergantung pada modul server.
 */
import type { AccountType, AssetClass } from "@/generated/prisma/enums";
import type { DateOnly, DateRange } from "@/lib/dates";
import type { TransactionView } from "@/server/modules/transactions/transactions.service";
import type { DashboardPeriod } from "./dashboard.schema";

export type Granularity = "day" | "week" | "month";

export type FlowPoint = { bucket: DateOnly; income: string; expense: string; net: string };
export type CategorySlice = { categoryId: string | null; name: string; amount: string; share: number };
/** group "account": per jenis akun (INVESTMENT = kas RDN); group "asset": nilai pasar portofolio per kelas aset. */
export type AllocationSlice =
  | { group: "account"; type: AccountType; amount: string; share: number }
  | { group: "asset"; type: AssetClass; amount: string; share: number };
export type NetWorthPoint = { date: DateOnly; assets: string; liabilities: string; netWorth: string };
export type FlowSummary = { income: string; expense: string; net: string; savingRate: number | null };

export type DashboardData = {
  baseCurrency: string;
  period: DashboardPeriod;
  range: DateRange;
  /** Periode pembanding: sama panjang; bila periode ini masih berjalan, dipotong ke hari yang sama. */
  previous: DateRange;
  /** true bila periode pembanding dipotong karena periode ini belum selesai. */
  previousTruncated: boolean;
  /** Tanggal posisi kekayaan: akhir periode, maksimal hari ini. */
  asOf: DateOnly;
  wealth: {
    totalAssets: string;
    totalLiabilities: string;
    netWorth: string;
    totalSavings: string;
    /** Kas di akun bertipe Investasi + nilai pasar portofolio. */
    investmentValue: string;
    /** Nilai pasar portofolio (sudah termasuk di totalAssets dan investmentValue), mata uang dasar. */
    portfolioValue: string;
    /** Sisa utang (PAYABLE) yang sudah termasuk di totalLiabilities, mata uang dasar. */
    debtPayable: string;
    /** Sisa piutang (RECEIVABLE) yang sudah termasuk di totalAssets, mata uang dasar. */
    debtReceivable: string;
  };
  flow: FlowSummary & { previous: FlowSummary };
  granularity: Granularity;
  incomeExpense: FlowPoint[];
  /** 12 bulan yang berakhir di bulan akhir periode. */
  monthlyCashFlow: FlowPoint[];
  expenseByCategory: CategorySlice[];
  allocation: AllocationSlice[];
  netWorthHistory: NetWorthPoint[];
  /** Hanya disertakan bila pemanggil boleh membaca transaksi (lihat route API). */
  recent?: TransactionView[];
  /** Mata uang tanpa kurs sama sekali: saldo & transaksinya tidak ikut dihitung. */
  missingRates: string[];
};
