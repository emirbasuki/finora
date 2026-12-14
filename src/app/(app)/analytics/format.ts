import { formatMoney, formatPercent } from "@/lib/money";

export type FactKind = "money" | "ratio" | "months" | "count";

/** Format nilai input metrik/insight sesuai jenisnya (string dari API, tanpa konversi ke float). */
export function formatFact(value: string, kind: FactKind, currency: string): string {
  if (kind === "money") return formatMoney(value, { currency });
  if (kind === "ratio") return formatPercent(value);
  if (kind === "months") return formatMonths(value);
  return value;
}

export function formatMonths(value: string): string {
  return `${value.replace(".", ",")} bulan`;
}
