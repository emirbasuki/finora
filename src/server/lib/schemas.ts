import { z } from "zod";
import { isDateOnly, type DateOnly } from "@/lib/dates";
import { MONEY_INPUT_PATTERN, parseApiMoney, type Money } from "@/lib/money";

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

