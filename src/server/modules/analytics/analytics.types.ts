/**
 * Tipe data analitik. Dipisah dari analytics.service.ts (`server-only`) agar komponen klien
 * bisa memakainya. Aturan angka: uang = string 4 desimal, rasio = string 6 desimal,
 * bulan (months) = string 2 desimal, tanggal = ISO "YYYY-MM-DD", bulan = "YYYY-MM".
 */
import type { DateOnly, DateRange, YearMonth } from "@/lib/dates";
import type { Money } from "@/lib/money";

// ---------------------------------------------------------------------------
// Arus kas mentah (internal service/kalkulasi)
// ---------------------------------------------------------------------------

export type FlowKind = "INCOME" | "EXPENSE";

/** Total entry per hari, tipe, mata uang, dan kategori induk (untuk pemasukan maupun pengeluaran). */
export type CategoryFlowRow = {
  date: string;
  type: FlowKind;
  currency: string;
  categoryId: string | null;
  category: string | null;
  total: string;
};

/** `value` bertanda dalam mata uang dasar: pemasukan positif, pengeluaran negatif (refund positif). */
export type ConvertedFlow = CategoryFlowRow & { value: Money };

// ---------------------------------------------------------------------------
// Metrik kesehatan keuangan
// ---------------------------------------------------------------------------

export type MetricKey = "savingRate" | "emergencyFund" | "debtToAsset" | "debtService" | "investmentShare";
export type MetricStatus = "good" | "fair" | "attention" | "info" | "na";
export type MetricInputKind = "money" | "ratio" | "months" | "count";

export type MetricInput = { label: string; value: string; kind: MetricInputKind };

export type HealthMetric = {
  key: MetricKey;
  label: string;
  /** ratio = string 6 desimal; months = string 2 desimal; null = tidak dapat dihitung (status "na" atau "Aset 0"). */
  value: string | null;
  unit: "ratio" | "months";
  status: MetricStatus;
  /** Teks rumus (sama untuk UI, Excel, dan PDF; lihat analytics.formulas.ts). */
  formula: string;
  inputs: MetricInput[];
  /** Teks ambang status; null untuk metrik informasi. */
  thresholds: string | null;
  note: string | null;
};

/** Jendela hitung metrik: 3 bulan kalender penuh terakhir yang berakhir di bulan selesai terakhir <= bulan referensi. */
export type HealthWindow = {
  months: YearMonth[];
  start: DateOnly;
  end: DateOnly;
  /** Jumlah bulan di jendela yang sudah ada transaksinya (1..3; 0 = belum ada data di jendela). */
  n: number;
  /** Bulan selesai terakhir <= bulan referensi (= bulan terakhir jendela). */
  lastFullMonth: YearMonth;
};

// ---------------------------------------------------------------------------
// Perbandingan periode
// ---------------------------------------------------------------------------

export type FlowTotals = {
  income: string;
  expense: string;
  net: string;
  /** Rasio 6 desimal; null bila pemasukan <= 0. */
  savingRate: string | null;
};

/** change = (current - previous) / |previous| (rasio 6 desimal), null bila previous = 0. */
export type MetricDelta = {
  current: string | null;
  previous: string | null;
  diff: string | null;
  change: string | null;
};

export type PeriodComparison = {
  kind: "mom" | "yoy" | "ytd";
  currentRange: DateRange;
  previousRange: DateRange;
  /** true bila periode pembanding dipotong ke jumlah hari yang sama (periode ini belum selesai). */
  truncated: boolean;
  current: FlowTotals;
  previous: FlowTotals;
  income: MetricDelta;
  expense: MetricDelta;
  net: MetricDelta;
  /** Selisih dalam poin rasio (6 desimal); `change` selalu null. */
  savingRate: MetricDelta;
};

export type CategoryComparison = {
  /** null = "Tanpa kategori". */
  categoryId: string | null;
  name: string;
  kind: FlowKind;
  current: string;
  previous: string;
  sameMonthLastYear: string;
  diffMoM: string;
  changeMoM: string | null;
  changeYoY: string | null;
};

export type MonthFlow = { month: YearMonth } & FlowTotals;
export type YearTable = { year: number; months: MonthFlow[]; total: FlowTotals };

export type WealthSummary = {
  totalAssets: string;
  totalLiabilities: string;
  netWorth: string;
  investmentValue: string;
  portfolioValue: string;
  debtPayable: string;
  debtReceivable: string;
  /** Σ saldo akun likuid (dasar perhitungan dana darurat). */
  liquidBalance: string;
};

export type AnalyticsData = {
  baseCurrency: string;
  /** Bulan referensi. */
  month: YearMonth;
  /** true bila bulan referensi = bulan ini (belum selesai). */
  running: boolean;
  /** Posisi kekayaan: min(akhir bulan referensi, hari ini). */
  asOf: DateOnly;
  /** false = belum ada akun maupun transaksi (UI menampilkan empty state). */
  hasData: boolean;
  window: HealthWindow;
  emergencyFundTargetMonths: number;
  wealth: WealthSummary;
  health: HealthMetric[];
  mom: PeriodComparison;
  yoy: PeriodComparison;
  ytd: PeriodComparison;
  /** Per kategori induk (pemasukan dan pengeluaran), urut |diffMoM| terbesar. */
  categories: CategoryComparison[];
  /** Tahun bulan referensi dan tahun sebelumnya. */
  yearly: { current: YearTable; previous: YearTable };
  /** Mata uang tanpa kurs: saldo/transaksinya tidak ikut dihitung. */
  missingRates: string[];
};

// ---------------------------------------------------------------------------
// Net worth
// ---------------------------------------------------------------------------

export const NET_WORTH_RANGES = ["1y", "3y", "5y", "10y"] as const;
export type NetWorthRange = (typeof NET_WORTH_RANGES)[number];

export type NetWorthHistoryPoint = {
  date: DateOnly;
  assets: string;
  liabilities: string;
  netWorth: string;
  portfolioValue: string;
  debtPayable: string;
  debtReceivable: string;
};

export type NetWorthChange = {
  /** Titik pembanding (akhir bulan lalu / 12 bulan lalu). */
  previousDate: DateOnly;
  previous: string;
  diff: string;
  /** Rasio 6 desimal; null bila previous = 0. */
  change: string | null;
};

export type NetWorthHistoryData = {
  baseCurrency: string;
  range: NetWorthRange;
  asOf: DateOnly;
  /** Akhir tiap bulan, titik terakhir = hari ini; bulan sebelum ada data dibuang. */
  points: NetWorthHistoryPoint[];
  summary: {
    latest: NetWorthHistoryPoint | null;
    /** Terhadap akhir bulan lalu. */
    change1m: NetWorthChange | null;
    /** Terhadap akhir bulan yang sama 12 bulan lalu; null bila saat itu belum ada data. */
    change12m: NetWorthChange | null;
    /** Titik net worth tertinggi di `points` (yang paling awal bila sama). */
    peak: { date: DateOnly; netWorth: string } | null;
  };
  missingRates: string[];
};

// ---------------------------------------------------------------------------
// Deret bulanan (laporan / Power Query)
// ---------------------------------------------------------------------------

export type MonthlySeriesRow = {
  month: YearMonth;
  income: string;
  expense: string;
  net: string;
  savingRate: string | null;
  /** Kekayaan di akhir bulan (bulan berjalan: hari ini); null bila bulan itu sebelum ada data. */
  assets: string | null;
  liabilities: string | null;
  netWorth: string | null;
};

export type CategoryMonthlyRow = {
  month: YearMonth;
  kind: FlowKind;
  categoryId: string | null;
  category: string;
  amount: string;
};
