import { z } from "zod";
import { zCurrency, zDateOnly, zMoney, zOptionalText } from "@/server/lib/schemas";

export const ACCOUNT_TYPES = [
  "BANK",
  "CASH",
  "EWALLET",
  "SAVINGS",
  "INVESTMENT",
  "CREDIT_CARD",
  "PAYLATER",
  "OTHER",
] as const;
export type AccountTypeValue = (typeof ACCOUNT_TYPES)[number];

export const LIABILITY_TYPES: readonly AccountTypeValue[] = ["CREDIT_CARD", "PAYLATER"];
export const isLiabilityType = (t: AccountTypeValue) => LIABILITY_TYPES.includes(t);

const name = z.string().trim().min(1, "Nama wajib diisi").max(100, "Nama maksimal 100 karakter");

export const createAccountSchema = z.object({
  name,
  type: z.enum(ACCOUNT_TYPES),
  currency: zCurrency.default("IDR"),
  institution: zOptionalText(100),
  /** Default: true untuk akun non-liabilitas selain INVESTMENT. Liabilitas selalu false. */
  isLiquid: z.boolean().optional(),
  includeInNetWorth: z.boolean().default(true),
  color: zOptionalText(20),
  icon: zOptionalText(50),
  /**
   * Saldo awal (bertanda). Kartu kredit dengan tagihan Rp1jt → "-1000000".
   * Dicatat sebagai transaksi ADJUSTMENT (bukan pemasukan).
   */
  openingBalance: zMoney.optional(),
  openingDate: zDateOnly.optional(),
});
export type CreateAccountInput = z.infer<typeof createAccountSchema>;

export const updateAccountSchema = z
  .object({
    name,
    type: z.enum(ACCOUNT_TYPES),
    currency: zCurrency,
    institution: zOptionalText(100),
    isLiquid: z.boolean(),
    includeInNetWorth: z.boolean(),
    color: zOptionalText(20),
    icon: zOptionalText(50),
    sortOrder: z.number().int().min(0).max(10_000),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Tidak ada perubahan yang dikirim");
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;

export const listAccountsQuery = z.object({
  includeArchived: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});
