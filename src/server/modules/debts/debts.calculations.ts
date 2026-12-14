import { addMonths, compareDates, type DateOnly } from "@/lib/dates";
import { Decimal, displayDecimals, money, ZERO, type Money, type MoneyInput } from "@/lib/money";

/**
 * Perhitungan murni utang/piutang (tanpa database). Rumus lengkap: docs/06-perencanaan.md.
 */

export type ScheduleItem = { sequence: number; dueDate: DateOnly; amount: Money };

/** Sisa pokok = pokok − Σ pembayaran pokok (tidak pernah negatif). */
export function debtRemaining(principal: MoneyInput, principalPayments: Iterable<MoneyInput>): Money {
  let remaining = money(principal);
  for (const p of principalPayments) remaining = remaining.minus(money(p));
  return remaining.isNegative() ? ZERO : remaining;
}

/**
 * Jadwal cicilan FLAT bulanan berjangkar ke `firstDueDate` (31 Jan → 28/29 Feb → 31 Mar).
 *   cicilan = pokok / n + pokok × (bunga%/100) / 12
 * Dibulatkan ke desimal tampilan mata uang; cicilan terakhir menyerap selisih pembulatan sehingga
 * Σ cicilan = pokok + total bunga (total bunga = pokok × bunga%/100/12 × n, dibulatkan sama).
 * Bunga null/0 = cicilan pokok saja.
 */
export function flatSchedule(input: {
  principal: MoneyInput;
  /** Persen per tahun, mis. 12 = 12%. */
  interestRatePct: MoneyInput | null;
  count: number;
  firstDueDate: DateOnly;
  currency: string;
}): ScheduleItem[] {
  if (!Number.isInteger(input.count) || input.count < 1) throw new RangeError("Jumlah cicilan minimal 1.");
  const principal = money(input.principal);
  const rate = input.interestRatePct === null ? ZERO : money(input.interestRatePct);
  const decimals = displayDecimals(input.currency);
  const round = (v: Money) => v.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);

  const monthlyInterest = principal.times(rate).dividedBy(100).dividedBy(12);
  const total = round(principal.plus(monthlyInterest.times(input.count)));
  const regular = round(principal.dividedBy(input.count).plus(monthlyInterest));

  const items: ScheduleItem[] = [];
  let accumulated = ZERO;
  for (let i = 0; i < input.count; i++) {
    const last = i === input.count - 1;
    const amount = last ? total.minus(accumulated) : regular;
    accumulated = accumulated.plus(amount);
    items.push({ sequence: i + 1, dueDate: addMonths(input.firstDueDate, i), amount });
  }
  return items;
}

export type InstallmentStatusValue = "PAID" | "DUE" | "OVERDUE";

/**
 * paid = Σ (pokok + bunga) pembayaran yang tertaut ke cicilan.
 * PAID bila paid ≥ amount; OVERDUE bila lewat jatuh tempo dan belum lunas; selain itu DUE
 * (termasuk jatuh tempo hari ini dan pembayaran sebagian).
 */
export function installmentStatus(input: {
  amount: MoneyInput;
  paid: MoneyInput;
  dueDate: DateOnly;
  today: DateOnly;
}): InstallmentStatusValue {
  if (money(input.paid).gte(money(input.amount))) return "PAID";
  return compareDates(input.dueDate, input.today) < 0 ? "OVERDUE" : "DUE";
}

/**
 * Sisa pokok pada tanggal `asOf`: 0 sebelum utang dimulai; selain itu pokok − Σ pembayaran pokok
 * yang tanggalnya ≤ asOf.
 */
export function remainingAsOf(input: {
  principal: MoneyInput;
  startDate: DateOnly;
  payments: { date: DateOnly; principal: MoneyInput }[];
  asOf: DateOnly;
}): Money {
  if (compareDates(input.startDate, input.asOf) > 0) return ZERO;
  return debtRemaining(
    input.principal,
    input.payments.filter((p) => compareDates(p.date, input.asOf) <= 0).map((p) => p.principal),
  );
}

/**
 * Saran pemisahan pembayaran satu cicilan: bunga bulanan = pokok awal × bunga%/100/12 (dibulatkan),
 * pokok = cicilan − bunga, dibatasi sisa pokok. Hanya saran untuk form; pengguna boleh mengubahnya.
 */
export function suggestPaymentSplit(input: {
  installmentAmount: MoneyInput;
  /** Pokok awal utang (dasar bunga FLAT). */
  principal: MoneyInput;
  interestRatePct: MoneyInput | null;
  remaining: MoneyInput;
  currency: string;
}): { principal: Money; interest: Money } {
  const decimals = displayDecimals(input.currency);
  const amount = money(input.installmentAmount);
  const rate = input.interestRatePct === null ? ZERO : money(input.interestRatePct);
  let interest = money(input.principal)
    .times(rate)
    .dividedBy(1200)
    .toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
  if (interest.gt(amount)) interest = amount;
  let principalPart = amount.minus(interest);
  const remaining = money(input.remaining);
  if (principalPart.gt(remaining)) principalPart = remaining;
  return { principal: principalPart, interest };
}
