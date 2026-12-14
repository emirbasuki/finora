import { addDays, addMonths, compareDates, type DateOnly } from "@/lib/dates";

/**
 * Perhitungan jadwal transaksi berulang (murni, tanpa DB).
 * Semua kejadian berjangkar ke startDate (bukan ke kejadian sebelumnya), sehingga
 * 31 Jan bulanan menjadi 31 Jan → 28/29 Feb → 31 Mar (tidak "terseret" ke tanggal 28).
 */

export type RecurrenceFrequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

export type RecurrenceRule = {
  frequency: RecurrenceFrequency;
  /** ≥ 1: setiap N hari/minggu/bulan/tahun. */
  interval: number;
  startDate: DateOnly;
  endDate?: DateOnly | null;
};

/** Batas wajar kejadian per aturan per run (mencegah loop besar bila job lama tidak jalan). */
export const MAX_OCCURRENCES_PER_RUN = 400;

/** Kejadian ke-k (k = 0 adalah startDate). */
export function occurrenceAt(rule: RecurrenceRule, k: number): DateOnly {
  const n = k * rule.interval;
  switch (rule.frequency) {
    case "DAILY":
      return addDays(rule.startDate, n);
    case "WEEKLY":
      return addDays(rule.startDate, 7 * n);
    case "MONTHLY":
      return addMonths(rule.startDate, n);
    case "YEARLY":
      return addMonths(rule.startDate, 12 * n);
  }
}

function monthIndex(d: DateOnly): number {
  return Number(d.slice(0, 4)) * 12 + (Number(d.slice(5, 7)) - 1);
}

/** Indeks kejadian pertama yang tanggalnya ≥ from (endDate diabaikan). */
function firstIndexOnOrAfter(rule: RecurrenceRule, from: DateOnly): number {
  if (compareDates(from, rule.startDate) <= 0) return 0;
  let k: number;
  if (rule.frequency === "DAILY" || rule.frequency === "WEEKLY") {
    const stepDays = (rule.frequency === "DAILY" ? 1 : 7) * rule.interval;
    const diff = Math.round((Date.parse(`${from}T00:00:00Z`) - Date.parse(`${rule.startDate}T00:00:00Z`)) / 86_400_000);
    k = Math.ceil(diff / stepDays);
  } else {
    const stepMonths = (rule.frequency === "MONTHLY" ? 1 : 12) * rule.interval;
    // Perkiraan dari selisih bulan, lalu dikoreksi maju (clamp akhir bulan bisa membuat meleset ±1).
    k = Math.max(0, Math.floor((monthIndex(from) - monthIndex(rule.startDate)) / stepMonths) - 1);
  }
  while (compareDates(occurrenceAt(rule, k), from) < 0) k += 1;
  return k;
}

/** Kejadian pertama pada/setelah `from`; null bila sudah melewati endDate. */
export function firstOccurrenceOnOrAfter(rule: RecurrenceRule, from: DateOnly): DateOnly | null {
  const date = occurrenceAt(rule, firstIndexOnOrAfter(rule, from));
  return rule.endDate && compareDates(date, rule.endDate) > 0 ? null : date;
}

/** Kejadian pertama setelah `date` (endDate diabaikan; pemanggil membandingkannya sendiri). */
export function nextOccurrenceAfter(rule: RecurrenceRule, date: DateOnly): DateOnly {
  return occurrenceAt(rule, firstIndexOnOrAfter(rule, addDays(date, 1)));
}

/** Semua kejadian dalam [from, to] (inklusif), dibatasi endDate dan `limit`. */
export function occurrencesBetween(
  rule: RecurrenceRule,
  from: DateOnly,
  to: DateOnly,
  limit: number = MAX_OCCURRENCES_PER_RUN,
): DateOnly[] {
  const last = rule.endDate && compareDates(rule.endDate, to) < 0 ? rule.endDate : to;
  const out: DateOnly[] = [];
  for (let k = firstIndexOnOrAfter(rule, from); out.length < limit; k += 1) {
    const date = occurrenceAt(rule, k);
    if (compareDates(date, last) > 0) break;
    out.push(date);
  }
  return out;
}
