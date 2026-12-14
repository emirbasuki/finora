import { addDays, addMonths, compareDates, diffInDays, type DateOnly, type DateRange } from "@/lib/dates";
import { Decimal, ZERO, type Money } from "@/lib/money";

/**
 * Perhitungan murni budget (tanpa DB). Periode berjangkar ke startDate:
 * WEEKLY = blok 7 hari sejak startDate, MONTHLY = [addMonths(start,k), addMonths(start,k+1)−1].
 */

export type BudgetPeriodType = "WEEKLY" | "MONTHLY" | "CUSTOM";

export type BudgetDef = {
  periodType: BudgetPeriodType;
  startDate: DateOnly;
  endDate: DateOnly | null;
  isRepeating: boolean;
};

export type BudgetPhase = "UPCOMING" | "ACTIVE" | "ENDED";
export type BudgetPeriod = DateRange & { phase: BudgetPhase };

export type BudgetStatusValue = "OK" | "WARNING" | "EXCEEDED";

function min(a: DateOnly, b: DateOnly): DateOnly {
  return compareDates(a, b) <= 0 ? a : b;
}

/** Periode ke-k (tanpa pemotongan endDate). */
function periodByIndex(def: BudgetDef, k: number): DateRange {
  if (def.periodType === "WEEKLY") {
    const start = addDays(def.startDate, 7 * k);
    return { start, end: addDays(start, 6) };
  }
  return { start: addMonths(def.startDate, k), end: addDays(addMonths(def.startDate, k + 1), -1) };
}

/** Indeks periode yang memuat `ref` (ref ≥ startDate). */
function indexAt(def: BudgetDef, ref: DateOnly): number {
  if (def.periodType === "WEEKLY") return Math.floor(diffInDays(def.startDate, ref) / 7);
  const sy = Number(def.startDate.slice(0, 4));
  const sm = Number(def.startDate.slice(5, 7));
  const ry = Number(ref.slice(0, 4));
  const rm = Number(ref.slice(5, 7));
  let k = (ry - sy) * 12 + (rm - sm);
  if (compareDates(addMonths(def.startDate, k), ref) > 0) k -= 1;
  return Math.max(0, k);
}

/**
 * Periode budget yang relevan untuk tanggal `ref`.
 * - ref sebelum startDate → periode pertama, phase UPCOMING.
 * - ref setelah endDate (atau setelah satu-satunya periode bila tidak berulang) → periode terakhir, ENDED.
 * - Periode terakhir dipotong di endDate.
 * CUSTOM selalu satu periode [start, end] dan tidak pernah berulang.
 */
export function budgetPeriodAt(def: BudgetDef, ref: DateOnly): BudgetPeriod {
  const { startDate, endDate } = def;
  const clip = (r: DateRange): DateRange => (endDate ? { start: r.start, end: min(r.end, endDate) } : r);

  if (def.periodType === "CUSTOM") {
    const range = clip({ start: startDate, end: endDate ?? startDate });
    return { ...range, phase: phaseOf(range, ref) };
  }

  if (compareDates(ref, startDate) < 0) {
    const range = clip(periodByIndex(def, 0));
    return { ...range, phase: "UPCOMING" };
  }

  const repeating = def.isRepeating;
  const lastRef = endDate && compareDates(ref, endDate) > 0 ? endDate : ref;
  const k = repeating ? indexAt(def, lastRef) : 0;
  const range = clip(periodByIndex(def, k));
  const afterEnd = (endDate && compareDates(ref, endDate) > 0) || compareDates(ref, range.end) > 0;
  return { ...range, phase: afterEnd ? "ENDED" : "ACTIVE" };
}

function phaseOf(range: DateRange, ref: DateOnly): BudgetPhase {
  if (compareDates(ref, range.start) < 0) return "UPCOMING";
  if (compareDates(ref, range.end) > 0) return "ENDED";
  return "ACTIVE";
}

/** Tanggal acuan periode sebelumnya/berikutnya untuk navigasi (null bila tidak ada). */
export function adjacentPeriods(def: BudgetDef, period: DateRange): { prev: DateOnly | null; next: DateOnly | null } {
  const prev = def.isRepeating && def.periodType !== "CUSTOM" && compareDates(period.start, def.startDate) > 0 ? addDays(period.start, -1) : null;
  const hasNext =
    def.isRepeating && def.periodType !== "CUSTOM" && (!def.endDate || compareDates(addDays(period.end, 1), def.endDate) <= 0);
  return { prev, next: hasNext ? addDays(period.end, 1) : null };
}

/**
 * ratio = terpakai / batas. WARNING bila ratio ≥ ambang%; EXCEEDED bila ratio > 100%.
 * Batas ≤ 0 dianggap tidak valid: ratio 0, status OK.
 */
export function budgetStatus(spent: Money, limit: Money, thresholdPct: number): { ratio: Money; status: BudgetStatusValue } {
  if (limit.lte(0)) return { ratio: ZERO, status: "OK" };
  const ratio = spent.div(limit);
  if (ratio.gt(1)) return { ratio, status: "EXCEEDED" };
  if (ratio.gte(new Decimal(thresholdPct).div(100))) return { ratio, status: "WARNING" };
  return { ratio, status: "OK" };
}

/**
 * Kategori terpilih → [dirinya + subkategorinya]. `tree` daftar datar seluruh kategori pengguna.
 * Id yang tidak ada di tree tetap dipetakan ke dirinya sendiri.
 */
export function expandCategories(
  selected: readonly string[],
  tree: readonly { id: string; parentId: string | null }[],
): Map<string, string[]> {
  const childrenOf = new Map<string, string[]>();
  for (const c of tree) {
    if (!c.parentId) continue;
    const list = childrenOf.get(c.parentId) ?? [];
    list.push(c.id);
    childrenOf.set(c.parentId, list);
  }
  return new Map(selected.map((id) => [id, [id, ...(childrenOf.get(id) ?? [])]]));
}
