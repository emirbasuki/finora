import { z } from "zod";
import { parseMoneyInput, type Money } from "@/lib/money";
import { zDateOnly, zOptionalText } from "@/server/lib/schemas";

/**
 * Nominal dari iOS Shortcut: angka ("35000"), atau teks format Indonesia ("35.000", "Rp 1.250.000,50").
 * Number hanya diterima bila bilangan bulat (Shortcut mengirim angka dari keyboard numerik).
 */
const zFlexibleMoney = z.union([z.string(), z.number()]).transform((value, ctx): Money => {
  try {
    if (typeof value === "number") {
      if (!Number.isSafeInteger(value)) throw new TypeError("number harus bilangan bulat");
      return parseMoneyInput(String(value));
    }
    return parseMoneyInput(value);
  } catch {
    ctx.addIssue({ code: "custom", message: 'Nominal tidak valid. Contoh: "35000" atau "35.000"' });
    return z.NEVER;
  }
});

const TYPE_ALIASES: Record<string, "EXPENSE" | "INCOME"> = {
  expense: "EXPENSE",
  pengeluaran: "EXPENSE",
  keluar: "EXPENSE",
  income: "INCOME",
  pemasukan: "INCOME",
  masuk: "INCOME",
};

const name = z.string().trim().min(1).max(150);

export const quickTransactionSchema = z.object({
  type: z
    .string()
    .trim()
    .toLowerCase()
    .default("expense")
    .transform((v, ctx) => {
      const mapped = TYPE_ALIASES[v];
      if (!mapped) {
        ctx.addIssue({ code: "custom", message: 'type harus "expense"/"pengeluaran" atau "income"/"pemasukan"' });
        return z.NEVER;
      }
      return mapped;
    }),
  amount: zFlexibleMoney.refine((m) => m.gt(0), "Nominal harus lebih dari 0"),
  /** Nama akun (tidak peka huruf besar/kecil) atau id. */
  account: name,
  /** Nama kategori, "Induk / Sub", atau id. Kosong → kategori "Lainnya". */
  category: name.optional(),
  description: zOptionalText(255),
  /** Default: hari ini (zona waktu profil). */
  date: zDateOnly.optional(),
  idempotencyKey: z
    .string()
    .trim()
    .min(8)
    .max(100)
    .regex(/^[A-Za-z0-9._:-]+$/)
    .refine(
      (k) => !/^(opening|seed|debtpay|recurring|goal|invest):/i.test(k),
      "Awalan idempotencyKey ini dipakai sistem (opening:/seed:/debtpay:/recurring:/goal:/invest:)",
    )
    .optional(),
});
export type QuickTransactionInput = z.infer<typeof quickTransactionSchema>;

export const quickBalanceCheckSchema = z.object({
  account: name,
  /** Saldo di aplikasi bank/e-wallet, format bebas ("1.250.000"). Tagihan kartu kredit: negatif. */
  balance: zFlexibleMoney,
  /** true: catat selisih sebagai penyesuaian. */
  adjust: z.boolean().default(false),
});
