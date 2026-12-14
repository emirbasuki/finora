import { Decimal, MAX_ABS_VALUE, money, type Money, type MoneyInput } from "@/lib/money";

/**
 * Kuantitas aset, harga satuan, kurs, dan rasio memakai Decimal seperti uang, tetapi dengan skala sendiri.
 *
 * - Kuantitas : NUMERIC(28,10)  (lembar, unit, gram, koin; kripto bisa sangat kecil)
 * - Harga     : NUMERIC(24,8)
 * - Kurs      : NUMERIC(24,10)
 * - Rasio split: NUMERIC(18,8)
 * - Rasio metrik (ROI, dst.) : string 6 desimal
 *
 * File ini aman dipakai di klien maupun server.
 */
export const QTY_SCALE = 10;
export const PRICE_SCALE = 8;
export const RATE_SCALE = 10;
export const SPLIT_SCALE = 8;
export const RATIO_SCALE = 6;

/** Digit bulat maksimal sesuai kolom database. */
export const QTY_MAX_INT_DIGITS = 18;
export const PRICE_MAX_INT_DIGITS = 16;
export const RATE_MAX_INT_DIGITS = 14;
export const SPLIT_MAX_INT_DIGITS = 10;

/** 1 lot saham Bursa Efek Indonesia = 100 lembar. */
export const LOT_SIZE = 100;

function toScaled(value: MoneyInput, scale: number): string {
  return money(value).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale);
}

/** String untuk JSON/DB: kuantitas 10 desimal. Bulatkan hasil perhitungan lebih dulu bila > 20 desimal. */
export const toQtyString = (value: MoneyInput) => toScaled(value, QTY_SCALE);
/** Harga satuan 8 desimal. */
export const toPriceString = (value: MoneyInput) => toScaled(value, PRICE_SCALE);
/** Kurs 10 desimal. */
export const toRateString = (value: MoneyInput) => toScaled(value, RATE_SCALE);
/** Rasio metrik (mis. ROI) 6 desimal. */
export const toRatioString = (value: MoneyInput) => toScaled(value, RATIO_SCALE);
/** Rasio split 8 desimal. */
export const toSplitRatioString = (value: MoneyInput) => toScaled(value, SPLIT_SCALE);

/**
 * Parse input pengguna format Indonesia: titik = pemisah ribuan, koma = desimal.
 * "1.250,5" → 1250.5; "0,00012345" → 0.00012345; "12500" → 12500.
 * Melempar TypeError (format) atau RangeError (terlalu besar / terlalu banyak desimal).
 */
export function parseDecimalInput(input: string, maxDecimals: number, maxIntDigits = QTY_MAX_INT_DIGITS): Money {
  const cleaned = input.replace(/\s/g, "");
  if (!/^\d[\d.]*(,\d*)?$|^,\d+$/.test(cleaned)) {
    throw new TypeError(`Angka tidak valid: "${input}"`);
  }
  const [intPart = "", fracPart = ""] = cleaned.split(",");
  if (intPart.includes(".") && !/^\d{1,3}(\.\d{3})+$/.test(intPart)) {
    throw new TypeError(`Pemisah ribuan tidak valid: "${input}"`);
  }
  const intDigits = intPart.replace(/\./g, "").replace(/^0+(?=\d)/, "") || "0";
  if (intDigits.length > maxIntDigits) throw new RangeError(`Angka terlalu besar: "${input}"`);
  if (fracPart.length > maxDecimals) {
    throw new RangeError(`Maksimal ${maxDecimals} angka di belakang koma: "${input}"`);
  }
  const value = new Decimal(`${intDigits}${fracPart ? `.${fracPart}` : ""}`);
  if (value.abs().gte(MAX_ABS_VALUE)) throw new RangeError(`Angka terlalu besar: "${input}"`);
  return value;
}

/** Nilai API ("1250.5000000000") → teks untuk diedit di form ("1.250,5"). */
export function decimalToInput(value: string | null | undefined): string {
  if (!value) return "";
  const [intPart = "0", frac = ""] = value.split(".");
  const digits = intPart.replace(/^-/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const decimals = frac.replace(/0+$/, "");
  return `${intPart.startsWith("-") ? "-" : ""}${digits}${decimals ? `,${decimals}` : ""}`;
}

let qtyFormatter: Intl.NumberFormat | undefined;

/** Angka tanpa nol di belakang koma, pemisah id-ID, hingga 10 desimal (tanpa pembulatan ke float). */
export function formatDecimal(value: MoneyInput, maxDecimals = QTY_SCALE): string {
  const rounded = money(value).toDecimalPlaces(maxDecimals, Decimal.ROUND_HALF_UP);
  if (maxDecimals === QTY_SCALE) {
    qtyFormatter ??= new Intl.NumberFormat("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: QTY_SCALE });
    return qtyFormatter.format(rounded.toFixed() as `${number}`);
  }
  return new Intl.NumberFormat("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: maxDecimals }).format(
    rounded.toFixed() as `${number}`,
  );
}

/**
 * Tampilan kuantitas. Saham Indonesia dipegang dalam lembar tetapi dibaca dalam lot:
 * 200 → "2 lot (200 lembar)"; 250 → "250 lembar". Kelas lain: angka saja (satuan dari label aset).
 */
export function formatQuantity(quantity: MoneyInput, assetClass: string): string {
  const q = money(quantity);
  if (assetClass === "ID_STOCK") {
    if (q.gt(0) && q.mod(LOT_SIZE).isZero()) {
      return `${formatDecimal(q.dividedBy(LOT_SIZE))} lot (${formatDecimal(q)} lembar)`;
    }
    return `${formatDecimal(q)} lembar`;
  }
  return formatDecimal(q);
}

/** Lot → lembar (saham Indonesia). */
export function lotsToShares(lots: MoneyInput): Money {
  return money(lots).times(LOT_SIZE);
}
