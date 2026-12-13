import DecimalBase from "decimal.js";

/**
 * Semua nilai uang di Finora memakai Decimal, tidak pernah `number`.
 *
 * - Database  : NUMERIC(20,4)
 * - Server    : Money (decimal.js)
 * - JSON API  : string, mis. "1250000.5000"
 * - Tampilan  : dibulatkan half-up hanya saat diformat
 *
 * File ini aman dipakai di klien maupun server.
 */

/** Salinan Decimal dengan konfigurasi sendiri agar tidak mengubah konfigurasi global. */
export const Decimal = DecimalBase.clone({
  precision: 40,
  rounding: DecimalBase.ROUND_HALF_UP,
  toExpNeg: -30,
  toExpPos: 30,
});
export type Money = InstanceType<typeof Decimal>;

/** Skala penyimpanan di database (NUMERIC(20,4)). */
export const MONEY_SCALE = 4;

/** Desimal tampilan per mata uang (ISO 4217 minor units). */
const DISPLAY_DECIMALS: Record<string, number> = { IDR: 0, JPY: 0, KRW: 0 };

export function displayDecimals(currency: string): number {
  return DISPLAY_DECIMALS[currency] ?? 2;
}

/** Objek mirip Decimal, mis. Prisma.Decimal yang dikembalikan Prisma Client. */
type DecimalLike = { toString(): string; isFinite?: () => boolean };

export type MoneyInput = Money | DecimalLike | string | number | bigint;

// Notasi eksponen diterima karena Prisma.Decimal.toString() memakainya untuk nilai sangat kecil (mis. "1e-8").
const NUMERIC_STRING = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/**
 * Batas aman. Nilai di luar ini bukan nominal yang masuk akal dan berbahaya:
 * money("1e+1000000000") lalu .toFixed() akan membuat string 1 miliar digit (server kehabisan memori).
 * Cakupan: uang NUMERIC(20,4) < 1e16, kuantitas NUMERIC(28,10) < 1e18.
 */
export const MAX_ABS_VALUE = new DecimalBase("1e18");
export const MAX_DECIMAL_PLACES = 20;

/** Nominal untuk input eksternal (API/form): tanpa eksponen, ≤ 16 digit bulat, ≤ 4 desimal (NUMERIC(20,4)). */
export const MONEY_INPUT_PATTERN = /^[+-]?\d{1,16}(\.\d{1,4})?$/;

/**
 * Membuat Money dari berbagai input. `number` hanya diterima bila bilangan bulat
 * aman, karena pecahan float (0.1 + 0.2) sudah tidak presisi sebelum sampai ke sini.
 */
export function money(value: MoneyInput): Money {
  if (value instanceof Decimal) return value;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError(`Nilai uang number harus bilangan bulat aman, diterima: ${value}. Kirim sebagai string.`);
    }
    return new Decimal(value);
  }
  if (typeof value === "bigint") return assertSane(new Decimal(value.toString()), value.toString());

  const text = typeof value === "string" ? value.trim() : value.toString();
  if (text.length > 100 || !NUMERIC_STRING.test(text)) {
    throw new TypeError(`Format nilai uang tidak valid: "${text.slice(0, 40)}"`);
  }
  return assertSane(new Decimal(text), text);
}

function assertSane(d: Money, text: string): Money {
  if (!d.isFinite() || d.abs().gte(MAX_ABS_VALUE) || d.decimalPlaces() > MAX_DECIMAL_PLACES) {
    throw new RangeError(`Nilai di luar rentang yang didukung: "${text.slice(0, 40)}"`);
  }
  return d;
}

/**
 * Parser ketat untuk nominal dari luar (body API, Shortcut, query): format "12500" atau "-35000.5",
 * tanpa eksponen, ≤ 16 digit bulat, ≤ 4 desimal. Gunakan ini (lewat skema Zod) untuk semua input API.
 */
export function parseApiMoney(input: string): Money {
  const text = input.trim();
  if (!MONEY_INPUT_PATTERN.test(text)) {
    throw new TypeError("Nominal harus angka desimal tanpa pemisah ribuan, maksimal 16 digit dan 4 angka desimal.");
  }
  return new Decimal(text);
}

export const ZERO: Money = new Decimal(0);

export function sumMoney(values: Iterable<MoneyInput>): Money {
  let total = ZERO;
  for (const v of values) total = total.plus(money(v));
  return total;
}

/** Dibulatkan ke skala database. Dipakai sebelum menyimpan hasil perhitungan (mis. pembagian). */
export function roundToStorage(value: MoneyInput): Money {
  return money(value).toDecimalPlaces(MONEY_SCALE, Decimal.ROUND_HALF_UP);
}

/** Bentuk string untuk JSON API: selalu 4 desimal, tanpa notasi eksponen. */
export function toApiString(value: MoneyInput): string {
  return roundToStorage(value).toFixed(MONEY_SCALE);
}

/** Pembagian aman: mengembalikan null bila pembagi nol (mis. saving rate tanpa pemasukan). */
export function safeRatio(numerator: MoneyInput, denominator: MoneyInput): Money | null {
  const d = money(denominator);
  if (d.isZero()) return null;
  return money(numerator).dividedBy(d);
}

/**
 * Parse input pengguna format Indonesia: "Rp 1.250.000", "1.250.000,50", "-35.000", "12500".
 * Titik = pemisah ribuan, koma = desimal (maks. 4). Melempar TypeError/RangeError bila tidak valid.
 */
export function parseMoneyInput(input: string): Money {
  // U+2212 (minus matematis) muncul saat menyalin teks dari beberapa aplikasi.
  const cleaned = input.replace(/rp/gi, "").replace(/\s/g, "").replace(/\u2212/g, "-");
  if (!/^[+-]?[\d.]*(,\d{0,4})?$/.test(cleaned) || !/\d/.test(cleaned)) {
    throw new TypeError(`Nominal tidak valid: "${input}"`);
  }
  const [intPart = "", fracPart] = cleaned.split(",");
  const sign = intPart.startsWith("-") ? "-" : "";
  const digits = intPart.replace(/^[+-]/, "");
  if (digits.includes(".") && !/^\d{1,3}(\.\d{3})+$/.test(digits)) {
    throw new TypeError(`Pemisah ribuan tidak valid: "${input}"`);
  }
  const intDigits = digits.replace(/\./g, "") || "0";
  if (intDigits.length > 16) throw new RangeError(`Nominal terlalu besar: "${input}"`);
  const normalized = `${sign}${intDigits}${fracPart ? `.${fracPart}` : ""}`;
  return money(normalized);
}

const formatterCache = new Map<string, Intl.NumberFormat>();

function getFormatter(currency: string, locale: string, decimals: number, style: "currency" | "decimal") {
  const key = `${locale}|${currency}|${decimals}|${style}`;
  let f = formatterCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, {
      style,
      currency: style === "currency" ? currency : undefined,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    formatterCache.set(key, f);
  }
  return f;
}

export type FormatMoneyOptions = {
  currency?: string;
  locale?: string;
  /** Tampilkan simbol mata uang (default true). */
  symbol?: boolean;
  /** Paksa jumlah desimal (default mengikuti mata uang). */
  decimals?: number;
};

/**
 * Format untuk tampilan, mis. "Rp 1.250.000". Pembulatan half-up dilakukan di sini
 * dengan Decimal, lalu Intl menerima string desimal (presisi tidak hilang ke float).
 */
export function formatMoney(value: MoneyInput, options: FormatMoneyOptions = {}): string {
  const { currency = "IDR", locale = "id-ID", symbol = true } = options;
  const decimals = options.decimals ?? displayDecimals(currency);
  let rounded = money(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
  if (rounded.isZero()) rounded = ZERO; // hindari "-Rp 0"
  const formatter = getFormatter(currency, locale, decimals, symbol ? "currency" : "decimal");
  // Intl.NumberFormat menerima string desimal (Intl.NumberFormat v3), tanpa konversi ke float.
  return formatter.format(rounded.toFixed(decimals) as `${number}`);
}

/** Persentase untuk tampilan, mis. ratio 0.8125 → "81,3%". null → "–". */
export function formatPercent(ratio: MoneyInput | null, decimals = 1, locale = "id-ID"): string {
  if (ratio === null) return "–";
  const pct = money(ratio).times(100).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
  return `${getFormatter("IDR", locale, decimals, "decimal").format(pct.toFixed(decimals) as `${number}`)}%`;
}
