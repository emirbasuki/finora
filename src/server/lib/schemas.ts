import { z } from "zod";
import { isDateOnly, isYearMonth, type DateOnly, type YearMonth } from "@/lib/dates";
import { Decimal, MONEY_INPUT_PATTERN, parseApiMoney, type Money } from "@/lib/money";

/**
 * Potongan skema Zod yang dipakai berulang oleh modul API.
 * Uang selalu diterima sebagai STRING ("12500" atau "12500.50") agar tidak lewat float.
 */

/** Nominal uang (boleh negatif/nol) → Money. */
export const zMoney = z
  .string()
  .trim()
  .regex(MONEY_INPUT_PATTERN, "Nominal harus angka desimal tanpa pemisah ribuan (maks. 16 digit, 4 desimal)")
  .transform((v): Money => parseApiMoney(v));

/** Nominal uang > 0. */
export const zPositiveMoney = zMoney.refine((m) => m.gt(0), "Nominal harus lebih dari 0");

/** Nominal uang ≥ 0. */
export const zNonNegativeMoney = zMoney.refine((m) => m.gte(0), "Nominal tidak boleh negatif");

/** Tanggal "YYYY-MM-DD". */
export const zDateOnly = z
  .string()
  .trim()
  .refine(isDateOnly, "Tanggal harus berformat YYYY-MM-DD")
  .transform((v) => v as DateOnly);

/** Bulan "YYYY-MM". */
export const zMonth = z
  .string()
  .trim()
  .refine(isYearMonth, "Bulan harus berformat YYYY-MM")
  .transform((v) => v as YearMonth);

export const zUuid = z.uuid("ID tidak valid");

/** Teks opsional: string kosong/spasi dianggap null. */
export function zOptionalText(max: number) {
  return z
    .string()
    .trim()
    .max(max, `Maksimal ${max} karakter`)
    .nullish()
    .transform((v) => (v ? v : null));
}

/** Boolean dari query string ("true"/"false"/"1"/"0"). */
export const zQueryBool = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

/** Kode mata uang ISO 4217 (3 huruf besar). */
export const zCurrency = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, "Kode mata uang harus 3 huruf (mis. IDR)");


// ---------------------------------------------------------------------------
// Angka non-uang (investasi): selalu string, tanpa eksponen, batas digit sesuai kolom database.
// ---------------------------------------------------------------------------

/** String desimal tanpa tanda/eksponen dengan batas digit bulat dan desimal; Decimal baru dibuat setelah lolos pola. */
function zDecimalString(intDigits: number, decimals: number, what: string) {
  const pattern = new RegExp(`^\\d{1,${intDigits}}(\\.\\d{1,${decimals}})?$`);
  return z
    .string()
    .trim()
    .refine((v) => pattern.test(v), `${what} harus angka desimal tanpa pemisah ribuan (maks. ${intDigits} digit bulat, ${decimals} desimal)`)
    .transform((v): Money => new Decimal(v));
}

/** Kuantitas aset > 0 (NUMERIC(28,10): ≤ 18 digit bulat, ≤ 10 desimal). */
export const zQuantity = zDecimalString(18, 10, "Kuantitas").refine((m) => m.gt(0), "Kuantitas harus lebih dari 0");

/** Harga satuan ≥ 0 (NUMERIC(24,8): ≤ 16 digit bulat, ≤ 8 desimal). */
export const zPrice = zDecimalString(16, 8, "Harga");

/** Kurs > 0 (NUMERIC(24,10): ≤ 14 digit bulat, ≤ 10 desimal). */
export const zFxRate = zDecimalString(14, 10, "Kurs").refine((m) => m.gt(0), "Kurs harus lebih dari 0");

/** Rasio split > 0 (NUMERIC(18,8): ≤ 10 digit bulat, ≤ 8 desimal). 5 = 1:5, 0.2 = reverse split 5:1. */
export const zSplitRatio = zDecimalString(10, 8, "Rasio split").refine((m) => m.gt(0), "Rasio split harus lebih dari 0");
