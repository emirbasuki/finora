import { addMonths, compareDates, monthsUntilCeil, type DateOnly } from "@/lib/dates";
import { Decimal, ZERO, type Money } from "@/lib/money";

/** Perhitungan murni progres tujuan tabungan (tanpa DB). */

export type GoalContributionPoint = { date: DateOnly; amount: Money };

export type GoalProgressInput = {
  targetAmount: Money;
  deadline: DateOnly | null;
  /** Kontribusi bertanda (+ setoran, − penarikan) yang masih berlaku. */
  contributions: GoalContributionPoint[];
  today: DateOnly;
};

export type GoalProgress = {
  collected: Money;
  shortfall: Money;
  /** collected / target (bisa > 1). */
  ratio: Money;
  /** null bila tanpa deadline. Deadline lewat → 1. */
  monthsLeft: number | null;
  requiredPerMonth: Money | null;
  /** Rata-rata kontribusi bersih per bulan dalam 3 bulan terakhir. */
  avg3m: Money;
  estimatedDate: DateOnly | null;
  /** null bila tanpa deadline. */
  onTrack: boolean | null;
};

/** Perkiraan lebih dari 100 tahun dianggap tidak bermakna. */
const MAX_ESTIMATE_MONTHS = 1200;

export function goalProgress(input: GoalProgressInput): GoalProgress {
  const { targetAmount, deadline, contributions, today } = input;
  const collected = contributions.reduce((sum, c) => sum.plus(c.amount), ZERO);
  const shortfall = Decimal.max(ZERO, targetAmount.minus(collected));
  const ratio = targetAmount.gt(0) ? collected.div(targetAmount) : ZERO;

  const monthsLeft = deadline ? Math.max(1, monthsUntilCeil(today, deadline)) : null;
  const requiredPerMonth = monthsLeft ? shortfall.div(monthsLeft) : null;

  // Jendela (today − 3 bulan, today]: tanggal sama persis dengan batas bawah tidak dihitung.
  const from = addMonths(today, -3);
  const recent = contributions
    .filter((c) => compareDates(c.date, from) > 0 && compareDates(c.date, today) <= 0)
    .reduce((sum, c) => sum.plus(c.amount), ZERO);
  const avg3m = recent.div(3);

  let estimatedDate: DateOnly | null = null;
  if (shortfall.gt(0) && avg3m.gt(0)) {
    const months = shortfall.div(avg3m).ceil();
    if (months.lte(MAX_ESTIMATE_MONTHS)) estimatedDate = addMonths(today, months.toNumber());
  }

  let onTrack: boolean | null = null;
  if (deadline) {
    if (shortfall.isZero()) onTrack = true;
    else onTrack = estimatedDate !== null && compareDates(estimatedDate, deadline) <= 0;
  }

  return { collected, shortfall, ratio, monthsLeft, requiredPerMonth, avg3m, estimatedDate, onTrack };
}
