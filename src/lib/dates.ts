/**
 * Tanggal keuangan di Finora adalah "tanggal kalender" tanpa jam (kolom DATE),
 * direpresentasikan sebagai string "YYYY-MM-DD" (DateOnly) di seluruh kode.
 *
 * - "Hari ini" selalu dihitung di zona waktu user (default Asia/Jakarta),
 *   bukan zona waktu server (server production biasanya UTC).
 * - Aritmetika tanggal dilakukan di UTC tengah malam, sehingga tidak ada
 *   pergeseran akibat zona waktu atau DST.
 * - Prisma mengembalikan kolom @db.Date sebagai Date pada 00:00 UTC; gunakan
 *   toDbDate / fromDbDate untuk konversi.
 *
 * File ini aman dipakai di klien maupun server.
 */

export const APP_TIMEZONE = "Asia/Jakarta";

declare const dateOnlyBrand: unique symbol;
/** String "YYYY-MM-DD" yang sudah divalidasi. */
export type DateOnly = string & { readonly [dateOnlyBrand]: true };

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Rentang tahun yang didukung; di luar ini hampir pasti salah ketik. */
const MIN_YEAR = 1900;
const MAX_YEAR = 9999;

export function isDateOnly(value: string): value is DateOnly {
  const m = DATE_ONLY_RE.exec(value);
  if (!m) return false;
  const [, y, mo, d] = m.map(Number) as [number, number, number, number];
  if (y < MIN_YEAR || y > MAX_YEAR) return false;
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

export function dateOnly(value: string): DateOnly {
  if (!isDateOnly(value)) throw new TypeError(`Tanggal tidak valid (format YYYY-MM-DD): "${value}"`);
  return value;
}

function toUtc(d: DateOnly): Date {
  return new Date(`${d}T00:00:00.000Z`);
}

function fromUtc(date: Date): DateOnly {
  const year = date.getUTCFullYear();
  if (Number.isNaN(year) || year < MIN_YEAR || year > MAX_YEAR) {
    throw new RangeError(`Tanggal di luar rentang ${MIN_YEAR}–${MAX_YEAR}`);
  }
  return date.toISOString().slice(0, 10) as DateOnly;
}

/** Tanggal hari ini di zona waktu tertentu. */
export function today(timeZone: string = APP_TIMEZONE, now: Date = new Date()): DateOnly {
  // formatToParts, bukan format(): urutan/format string bawaan locale bisa berubah antar versi ICU.
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return dateOnly(`${get("year").padStart(4, "0")}-${get("month")}-${get("day")}`);
}

/** DateOnly → Date untuk kolom Prisma @db.Date. */
export function toDbDate(d: DateOnly): Date {
  return toUtc(d);
}

/** Date dari kolom Prisma @db.Date → DateOnly. */
export function fromDbDate(date: Date): DateOnly {
  return fromUtc(date);
}

export function addDays(d: DateOnly, days: number): DateOnly {
  const date = toUtc(d);
  date.setUTCDate(date.getUTCDate() + days);
  return fromUtc(date);
}

/** Tambah bulan; tanggal dipangkas ke akhir bulan bila perlu (31 Jan + 1 bulan = 28/29 Feb). */
export function addMonths(d: DateOnly, months: number): DateOnly {
  const date = toUtc(d);
  const day = date.getUTCDate();
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return fromUtc(target);
}

export function addYears(d: DateOnly, years: number): DateOnly {
  return addMonths(d, years * 12);
}

/** Senin sebagai awal minggu (kebiasaan di Indonesia, ISO 8601). */
export function startOfWeek(d: DateOnly): DateOnly {
  const dow = toUtc(d).getUTCDay(); // 0 = Minggu
  return addDays(d, -((dow + 6) % 7));
}

export function endOfWeek(d: DateOnly): DateOnly {
  return addDays(startOfWeek(d), 6);
}

export function startOfMonth(d: DateOnly): DateOnly {
  return `${d.slice(0, 7)}-01` as DateOnly;
}

export function endOfMonth(d: DateOnly): DateOnly {
  return addDays(addMonths(startOfMonth(d), 1), -1);
}

export function startOfYear(d: DateOnly): DateOnly {
  return `${d.slice(0, 4)}-01-01` as DateOnly;
}

export function endOfYear(d: DateOnly): DateOnly {
  return `${d.slice(0, 4)}-12-31` as DateOnly;
}

/** Negatif bila a < b, 0 bila sama, positif bila a > b. Format YYYY-MM-DD bisa dibandingkan sebagai string. */
export function compareDates(a: DateOnly, b: DateOnly): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Selisih hari b − a. */
export function diffInDays(a: DateOnly, b: DateOnly): number {
  return Math.round((toUtc(b).getTime() - toUtc(a).getTime()) / 86_400_000);
}

/**
 * Jumlah bulan dari `from` ke `to`, dibulatkan ke atas; minimal 1 bila `to` ≥ `from`.
 * Dipakai rumus "tabungan per bulan yang dibutuhkan" pada savings goal.
 * Mengembalikan 0 bila `to` sudah lewat.
 */
export function monthsUntilCeil(from: DateOnly, to: DateOnly): number {
  if (compareDates(to, from) < 0) return 0;
  const a = toUtc(from);
  const b = toUtc(to);
  let months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  if (compareDates(addMonths(from, months), to) < 0) months += 1;
  return Math.max(1, months);
}

// ---------------------------------------------------------------------------
// Periode filter (dashboard, laporan)
// ---------------------------------------------------------------------------

export type DateRange = { start: DateOnly; end: DateOnly };

export const PERIOD_PRESETS = ["today", "this_week", "this_month", "this_year"] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export const PERIOD_LABELS: Record<PeriodPreset | "custom", string> = {
  today: "Hari ini",
  this_week: "Minggu ini",
  this_month: "Bulan ini",
  this_year: "Tahun ini",
  custom: "Rentang khusus",
};

/** Rentang inklusif untuk preset, relatif terhadap `ref` (biasanya today()). */
export function getPresetRange(preset: PeriodPreset, ref: DateOnly): DateRange {
  switch (preset) {
    case "today":
      return { start: ref, end: ref };
    case "this_week":
      return { start: startOfWeek(ref), end: endOfWeek(ref) };
    case "this_month":
      return { start: startOfMonth(ref), end: endOfMonth(ref) };
    case "this_year":
      return { start: startOfYear(ref), end: endOfYear(ref) };
  }
}

/** Periode sebelumnya untuk perbandingan (mis. bulan lalu vs bulan ini). */
export function getPreviousPresetRange(preset: PeriodPreset, ref: DateOnly): DateRange {
  switch (preset) {
    case "today":
      return getPresetRange("today", addDays(ref, -1));
    case "this_week":
      return getPresetRange("this_week", addDays(ref, -7));
    case "this_month":
      return getPresetRange("this_month", addMonths(startOfMonth(ref), -1));
    case "this_year":
      return getPresetRange("this_year", addYears(startOfYear(ref), -1));
  }
}

/**
 * Periode pembanding yang adil: bila periode ini belum selesai (akhir > hari ini),
 * periode sebelumnya dipotong ke jumlah hari yang sama (mis. 1–13 Des vs 1–13 Nov).
 */
export function comparablePrevious(range: DateRange, previous: DateRange, now: DateOnly): { range: DateRange; truncated: boolean } {
  if (compareDates(range.end, now) <= 0 || compareDates(range.start, now) > 0) return { range: previous, truncated: false };
  const elapsed = diffInDays(range.start, now);
  const end = addDays(previous.start, elapsed);
  if (compareDates(end, previous.end) >= 0) return { range: previous, truncated: false };
  return { range: { start: previous.start, end }, truncated: true };
}

/** Validasi rentang khusus dari input pengguna. */
export function customRange(start: string, end: string): DateRange {
  const s = dateOnly(start);
  const e = dateOnly(end);
  if (compareDates(s, e) > 0) throw new RangeError("Tanggal mulai harus sebelum atau sama dengan tanggal akhir");
  return { start: s, end: e };
}

// ---------------------------------------------------------------------------
// Bulan kalender ("YYYY-MM"), dipakai analitik & laporan
// ---------------------------------------------------------------------------

declare const yearMonthBrand: unique symbol;
/** String "YYYY-MM" yang sudah divalidasi. */
export type YearMonth = string & { readonly [yearMonthBrand]: true };

const YEAR_MONTH_RE = /^(\d{4})-(\d{2})$/;

export function isYearMonth(value: string): value is YearMonth {
  const m = YEAR_MONTH_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  return y >= MIN_YEAR && y <= MAX_YEAR && mo >= 1 && mo <= 12;
}

export function yearMonth(value: string): YearMonth {
  if (!isYearMonth(value)) throw new TypeError(`Bulan tidak valid (format YYYY-MM): "${value}"`);
  return value;
}

/** Bulan dari sebuah tanggal: "2026-03-17" -> "2026-03". */
export function monthKey(d: DateOnly): YearMonth {
  return d.slice(0, 7) as YearMonth;
}

/** Tanggal 1 pada bulan itu. */
export function monthStart(ym: YearMonth): DateOnly {
  return `${ym}-01` as DateOnly;
}

/** Rentang inklusif satu bulan penuh; akhir bulan memperhitungkan tahun kabisat. */
export function monthRange(ym: YearMonth): DateRange {
  const start = monthStart(ym);
  return { start, end: endOfMonth(start) };
}

/** Geser bulan: addMonthsKey("2026-01", -1) = "2025-12". */
export function addMonthsKey(ym: YearMonth, months: number): YearMonth {
  return monthKey(addMonths(monthStart(ym), months));
}

/** Semua bulan dari `from` sampai `to` (inklusif), berurutan; kosong bila from > to. */
export function monthsBetween(from: YearMonth, to: YearMonth): YearMonth[] {
  const out: YearMonth[] = [];
  for (let m = from; m <= to; m = addMonthsKey(m, 1)) out.push(m);
  return out;
}

/** Format tampilan, mis. "13 Des 2026". */
export function formatDate(d: DateOnly, locale = "id-ID", style: "short" | "long" = "short"): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    day: "numeric",
    month: style === "short" ? "short" : "long",
    year: "numeric",
  }).format(toUtc(d));
}

/** Format tanggal + jam untuk timestamp (mis. "13 Des 2026, 14.20"), di zona waktu user. */
export function formatDateTime(value: Date | string, timeZone: string = APP_TIMEZONE, locale = "id-ID"): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(typeof value === "string" ? new Date(value) : value);
}
