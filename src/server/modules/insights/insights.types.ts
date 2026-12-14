/**
 * Tipe insight. Dipisah dari kode server agar komponen klien bisa memakainya.
 * Insight dihitung on-the-fly (tidak disimpan); hanya aturan `notify` yang dikirim sebagai notifikasi.
 */
import type { DateOnly, YearMonth } from "@/lib/dates";
import type { Money } from "@/lib/money";
import type { AnalyticsData, FlowKind, HealthMetric } from "@/server/modules/analytics/analytics.types";
import type { GoalView } from "@/server/modules/goals/goals.service";

export type InsightSeverity = "positive" | "info" | "warning";

export type InsightFact = { label: string; value: string; kind: "money" | "ratio" | "months" };

export type Insight = {
  ruleId: string;
  /** Kunci unik (dedupe per bulan), mis. "monthly-deficit:2026-11". */
  key: string;
  severity: InsightSeverity;
  title: string;
  body: string;
  href?: string;
  /** Rumus/penjelasan singkat bagaimana angka diperoleh. */
  formula?: string;
  facts: InsightFact[];
  /** Besar dampak (mata uang dasar, string 4 desimal) untuk mengurutkan insight dengan tingkat sama. */
  impact?: string;
};

/** Total satu kategori induk pada satu bulan (mata uang dasar). Pengeluaran bersih dari refund. */
export type CategoryMonthAmount = { month: YearMonth; kind: FlowKind; categoryId: string | null; name: string; amount: Money };
export type MonthTotal = { month: YearMonth; income: Money; expense: Money; net: Money };
export type NetWorthPointCtx = { date: DateOnly; assets: Money; liabilities: Money; netWorth: Money; hasData: boolean };

/** Konteks yang dibangun sekali lalu dibaca semua aturan. */
export type InsightContext = {
  today: DateOnly;
  /** Bulan referensi. */
  month: YearMonth;
  /** Bulan selesai terakhir <= bulan referensi; dasar aturan berbasis bulan (lonjakan, defisit). */
  lastFullMonth: YearMonth;
  baseCurrency: string;
  health: HealthMetric[];
  emergencyFundTargetMonths: number;
  /** 4 bulan berakhir di lastFullMonth (urut naik). */
  monthTotals: MonthTotal[];
  monthly: CategoryMonthAmount[];
  /** 13 titik akhir bulan (titik terakhir = asOf), urut naik. */
  netWorth: NetWorthPointCtx[];
  /** Tujuan tabungan berstatus ACTIVE. */
  goals: GoalView[];
  missingRates: string[];
  /** Rata-rata pemasukan bulanan di jendela metrik (0 bila belum ada bulan berdata). */
  avgMonthlyIncome: Money;
};

export interface InsightRule {
  id: string;
  /** true = hasilnya juga dikirim sebagai notifikasi INSIGHT oleh job harian. */
  notify?: boolean;
  evaluate(ctx: InsightContext): Insight[];
}

export type AnalyticsWithInsights = AnalyticsData & { insights: Insight[] };
