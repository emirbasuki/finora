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
