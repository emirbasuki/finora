import {
  Banknote,
  CreditCard,
  Landmark,
  type LucideIcon,
  PiggyBank,
  Smartphone,
  TrendingUp,
  Wallet,
  WalletCards,
} from "lucide-react";

export const ACCOUNT_TYPE_LABELS: Record<string, string> = {
  BANK: "Rekening bank",
  CASH: "Tunai",
  EWALLET: "E-wallet",
  SAVINGS: "Tabungan",
  INVESTMENT: "Investasi (RDN/broker)",
  CREDIT_CARD: "Kartu kredit",
  PAYLATER: "Paylater",
  OTHER: "Lainnya",
};

export const ACCOUNT_TYPE_ICONS: Record<string, LucideIcon> = {
  BANK: Landmark,
  CASH: Banknote,
  EWALLET: Smartphone,
  SAVINGS: PiggyBank,
  INVESTMENT: TrendingUp,
  CREDIT_CARD: CreditCard,
  PAYLATER: WalletCards,
  OTHER: Wallet,
};

/** Urutan tampil kelompok akun. */
export const ACCOUNT_TYPE_ORDER = ["BANK", "EWALLET", "CASH", "SAVINGS", "INVESTMENT", "CREDIT_CARD", "PAYLATER", "OTHER"];

export const TRANSACTION_TYPE_LABELS: Record<string, string> = {
  INCOME: "Pemasukan",
  EXPENSE: "Pengeluaran",
  TRANSFER: "Transfer",
  ADJUSTMENT: "Penyesuaian",
  INVESTMENT: "Investasi",
  DEBT: "Utang",
};

export const BALANCE_CHECK_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "muted" }> = {
  MATCHED: { label: "Cocok", tone: "ok" },
  ADJUSTED: { label: "Disesuaikan", tone: "ok" },
  UNRESOLVED: { label: "Ada selisih", tone: "warn" },
  STALE: { label: "Perlu dicek ulang", tone: "warn" },
};

export const RECURRING_FREQUENCY_LABELS: Record<string, { one: string; unit: string }> = {
  DAILY: { one: "Setiap hari", unit: "hari" },
  WEEKLY: { one: "Setiap minggu", unit: "minggu" },
  MONTHLY: { one: "Setiap bulan", unit: "bulan" },
  YEARLY: { one: "Setiap tahun", unit: "tahun" },
};

/** "Setiap bulan" / "Setiap 2 minggu". */
export function describeRecurrence(frequency: string, interval: number): string {
  const label = RECURRING_FREQUENCY_LABELS[frequency];
  if (!label) return frequency;
  return interval === 1 ? label.one : `Setiap ${interval} ${label.unit}`;
}

export const RECURRING_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Aktif",
  PAUSED: "Dijeda",
  FINISHED: "Selesai",
};

export const BUDGET_PERIOD_LABELS: Record<string, string> = {
  WEEKLY: "Mingguan",
  MONTHLY: "Bulanan",
  CUSTOM: "Periode khusus",
};

export const BUDGET_STATUS_LABELS: Record<string, string> = {
  OK: "Aman",
  WARNING: "Hampir habis",
  EXCEEDED: "Terlampaui",
};

export const BUDGET_PHASE_LABELS: Record<string, string> = {
  UPCOMING: "Belum mulai",
  ACTIVE: "Berjalan",
  ENDED: "Berakhir",
};

export const GOAL_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Berjalan",
  ACHIEVED: "Tercapai",
  CANCELLED: "Dibatalkan",
};

export const DEBT_KIND_LABELS: Record<string, string> = {
  PAYABLE: "Utang",
  RECEIVABLE: "Piutang",
};

export const DEBT_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Berjalan",
  PAID: "Lunas",
  WRITTEN_OFF: "Dihapusbukukan",
};

/** Status cicilan ditulis, bukan hanya diwarnai. DUE mencakup jatuh tempo hari ini dan pembayaran sebagian. */
export const INSTALLMENT_STATUS_LABELS: Record<string, string> = {
  PAID: "Lunas",
  DUE: "Belum lunas",
  OVERDUE: "Terlambat",
};

export const ASSET_CLASS_LABELS: Record<string, string> = {
  ID_STOCK: "Saham Indonesia",
  US_STOCK: "Saham AS",
  ETF: "ETF",
  MUTUAL_FUND: "Reksa dana",
  BOND: "Obligasi",
  SUKUK: "Sukuk",
  GOLD: "Emas",
  CRYPTO: "Kripto",
  DEPOSIT: "Deposito",
  OTHER: "Lainnya",
};

export const ASSET_UNIT_LABELS: Record<string, string> = {
  SHARE: "lembar",
  UNIT: "unit",
  GRAM: "gram",
  COIN: "koin",
  NOMINAL: "nominal",
};

export const INVESTMENT_TX_TYPE_LABELS: Record<string, string> = {
  BUY: "Beli",
  SELL: "Jual",
  DIVIDEND: "Dividen",
  SPLIT: "Split",
};

/** Label jenis transaksi investasi huruf kecil untuk kalimat ("beli", "jual"). */
export function investmentTxLabelLower(type: string): string {
  return (INVESTMENT_TX_TYPE_LABELS[type] ?? type).toLowerCase();
}

export const NOTIFICATION_TYPE_LABELS: Record<string, string> = {
  BUDGET_WARNING: "Budget hampir habis",
  BUDGET_EXCEEDED: "Budget terlampaui",
  GOAL_AT_RISK: "Tujuan berisiko",
  GOAL_ACHIEVED: "Tujuan tercapai",
  DEBT_DUE: "Utang jatuh tempo",
  RECURRING_CREATED: "Transaksi berulang",
  RECONCILIATION_STALE: "Rekonsiliasi",
  INSIGHT: "Wawasan",
  SYSTEM: "Sistem",
};
