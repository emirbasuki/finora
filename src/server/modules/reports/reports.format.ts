/**
 * Pemformatan teks bersama untuk Excel dan PDF (Bahasa Indonesia). Tidak bergantung pada library ekspor.
 * Rumus metrik memakai teks dari analytics.formulas.ts lewat HealthMetric.formula, jadi sama dengan UI.
 */
import { formatDateTime, type DateOnly, type YearMonth } from "@/lib/dates";
import { formatMoney, formatPercent } from "@/lib/money";
import type { HealthMetric, MetricInput } from "@/server/modules/analytics/analytics.types";
import type { InsightSeverity } from "@/server/modules/insights/insights.types";

export const MONTH_NAMES = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember",
];

/** "2026-03" -> "Maret 2026". */
export function monthLabel(m: YearMonth): string {
  return `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
}

/** "2026-03-07" -> "07/03/2026". */
export function dateLabel(d: DateOnly): string {
  return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
}

/** Waktu pembuatan laporan dalam WIB. */
export function generatedLabel(at: Date): string {
  return `${formatDateTime(at, "Asia/Jakarta")} WIB`;
}

export const SEVERITY_LABELS: Record<InsightSeverity, string> = {
  warning: "Perlu perhatian",
  positive: "Baik",
  info: "Informasi",
};

export function kindLabel(kind: "INCOME" | "EXPENSE"): string {
  return kind === "INCOME" ? "Pemasukan" : "Pengeluaran";
}

/** Nilai metrik untuk teks: persen untuk rasio, "x,xx bulan" untuk dana darurat, "-" bila tidak dapat dihitung. */
export function metricValueText(m: HealthMetric): string {
  if (m.value === null) return "-";
  return m.unit === "ratio" ? formatPercent(m.value) : `${m.value.replace(".", ",")} bulan`;
}

export function inputText(i: MetricInput, currency: string): string {
  switch (i.kind) {
    case "money":
      return formatMoney(i.value, { currency });
    case "ratio":
      return formatPercent(i.value);
    case "months":
      return `${i.value.replace(".", ",")} bulan`;
    default:
      return i.value;
  }
}

/** "Label: nilai; Label: nilai". */
export function inputsText(m: HealthMetric, currency: string): string {
  return m.inputs.map((i) => `${i.label}: ${inputText(i, currency)}`).join("; ");
}
