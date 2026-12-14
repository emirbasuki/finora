/**
 * Definisi rumus metrik, SATU sumber untuk UI, Excel, dan PDF. Aman dipakai di klien.
 * Teks ini harus selalu sesuai dengan analytics.calculations.ts; ubah keduanya bersamaan.
 */
import type { MetricKey } from "./analytics.types";

export const HEALTH_WINDOW_MONTHS = 3;

export type MetricDefinition = {
  label: string;
  unit: "ratio" | "months";
  formula: string;
  /** null = metrik informasi tanpa ambang. */
  thresholds: string | null;
};

export const METRIC_DEFINITIONS: Record<MetricKey, MetricDefinition> = {
  savingRate: {
    label: "Saving rate",
    unit: "ratio",
    formula: "(Pemasukan − Pengeluaran) ÷ Pemasukan, dihitung atas 3 bulan penuh terakhir",
    thresholds: "Baik ≥ 20% · Cukup 10% sampai < 20% · Perlu perhatian < 10%",
  },
  emergencyFund: {
    label: "Dana darurat",
    unit: "months",
    formula: "Saldo akun likuid ÷ (Pengeluaran 3 bulan terakhir ÷ jumlah bulan)",
    thresholds: null, // bergantung pada target user; lihat emergencyFundThresholds
  },
  debtToAsset: {
    label: "Rasio utang terhadap aset",
    unit: "ratio",
    formula: "Total liabilitas ÷ Total aset",
    thresholds: "Baik ≤ 30% · Cukup ≤ 50% · Perlu perhatian > 50%",
  },
  debtService: {
    label: "Rasio cicilan utang",
    unit: "ratio",
    formula: "(Σ pokok + Σ bunga pembayaran utang dalam 3 bulan terakhir) ÷ Pemasukan 3 bulan terakhir",
    thresholds: "Baik ≤ 30% · Cukup ≤ 40% · Perlu perhatian > 40%",
  },
  investmentShare: {
    label: "Porsi investasi",
    unit: "ratio",
    formula: "Nilai investasi (kas akun Investasi + nilai pasar portofolio) ÷ Total aset",
    thresholds: null,
  },
};

/** Ambang dana darurat bergantung pada target bulan di profil user. */
export function emergencyFundThresholds(targetMonths: number): string {
  // Format Indonesia (koma desimal), mis. target 3 → "1,5 bulan".
  const half = String(targetMonths / 2).replace(".", ",");
  return `Baik ≥ ${targetMonths} bulan · Cukup ≥ ${half} bulan · Perlu perhatian < ${half} bulan`;
}

export const STATUS_LABELS = {
  good: "Baik",
  fair: "Cukup",
  attention: "Perlu perhatian",
  info: "Informasi",
  na: "Belum dapat dihitung",
} as const;
