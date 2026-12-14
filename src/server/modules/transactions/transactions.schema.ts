import { z } from "zod";
import { zDateOnly, zMoney, zNonNegativeMoney, zOptionalText, zPositiveMoney, zUuid } from "@/server/lib/schemas";

const description = zOptionalText(255);
const notes = zOptionalText(2000);
/** Dari klien (mis. iOS Shortcut) agar retry tidak membuat transaksi ganda. */
const idempotencyKey = z
  .string()
  .trim()
  .min(8, "idempotencyKey minimal 8 karakter")
  .max(100)
  .regex(/^[A-Za-z0-9._:-]+$/, "idempotencyKey hanya boleh huruf, angka, dan . _ : -")
  .refine(
    (k) => !/^(opening|seed|debtpay|recurring|goal|invest):/i.test(k),
    "Awalan idempotencyKey ini dipakai sistem (opening:/seed:/debtpay:/recurring:/goal:/invest:)",
  )
  .optional();

const incomeExpense = {
  accountId: zUuid,
  categoryId: zUuid,
  /** Selalu positif; arah ditentukan type (dan isRefund). */
  amount: zPositiveMoney,
  /**
   * Refund/pembatalan: EXPENSE yang uangnya kembali (entry +), atau INCOME yang ditarik (entry −).
   * Tetap di kategori yang sama sehingga mengurangi total pengeluaran/pemasukan kategori itu.
   */
  isRefund: z.boolean().default(false),
  date: zDateOnly,
  description,
  notes,
};

export const incomeSchema = z.object({ type: z.literal("INCOME"), ...incomeExpense });
export const expenseSchema = z.object({ type: z.literal("EXPENSE"), ...incomeExpense });

export const transferSchema = z
  .object({
    type: z.literal("TRANSFER"),
    fromAccountId: zUuid,
    toAccountId: zUuid,
    amount: zPositiveMoney,
    /** Biaya admin (mis. BI-FAST Rp2.500), dicatat sebagai pengeluaran terpisah dari akun asal. */
    fee: zNonNegativeMoney.optional(),
    /** Default: kategori sistem BANK_FEE. */
    feeCategoryId: zUuid.optional(),
    date: zDateOnly,
    description,
    notes,
  })
  .refine((v) => v.fromAccountId !== v.toAccountId, {
    path: ["toAccountId"],
    message: "Akun tujuan harus berbeda dari akun asal",
  });

export const adjustmentSchema = z.object({
  type: z.literal("ADJUSTMENT"),
  accountId: zUuid,
  /** Bertanda: + menambah saldo, − mengurangi. */
  amount: zMoney.refine((m) => !m.isZero(), "Nominal penyesuaian tidak boleh 0"),
  date: zDateOnly,
  description,
  notes,
});

export const transactionInputSchema = z.discriminatedUnion("type", [
  incomeSchema,
  expenseSchema,
  transferSchema,
  adjustmentSchema,
]);
export type TransactionInput = z.infer<typeof transactionInputSchema>;

/** POST: input + idempotencyKey opsional. */
export const createTransactionSchema = z.intersection(transactionInputSchema, z.object({ idempotencyKey }));
export type CreateTransactionInput = z.infer<typeof createTransactionSchema>;

/** PUT: ganti seluruh isi transaksi (type tidak bisa diubah). */
export const updateTransactionSchema = transactionInputSchema;

export const TRANSACTION_SORTS = ["date_desc", "date_asc", "amount_desc", "amount_asc"] as const;
export const LISTABLE_TYPES = ["INCOME", "EXPENSE", "TRANSFER", "ADJUSTMENT", "INVESTMENT", "DEBT"] as const;

export const listTransactionsQuery = z
  .object({
    from: zDateOnly.optional(),
    to: zDateOnly.optional(),
    accountId: zUuid.optional(),
    /** Termasuk subkategorinya. */
    categoryId: zUuid.optional(),
    /** Satu atau beberapa type, dipisah koma: "INCOME,EXPENSE". */
    type: z
      .string()
      .transform((v) => v.split(",").map((t) => t.trim().toUpperCase()).filter(Boolean))
      .pipe(z.array(z.enum(LISTABLE_TYPES)).max(LISTABLE_TYPES.length))
      .optional(),
    q: z.string().trim().max(100).optional(),
    minAmount: zNonNegativeMoney.optional(),
    maxAmount: zNonNegativeMoney.optional(),
    sort: z.enum(TRANSACTION_SORTS).default("date_desc"),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
    /** true = tampilkan transaksi yang dihapus (untuk dipulihkan). */
    deleted: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ["to"], message: "Tanggal akhir sebelum tanggal awal" })
  .refine((v) => !v.minAmount || !v.maxAmount || v.minAmount.lte(v.maxAmount), {
    path: ["maxAmount"],
    message: "Nominal maksimum lebih kecil dari minimum",
  });
export type ListTransactionsQuery = z.infer<typeof listTransactionsQuery>;
