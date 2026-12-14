import { z } from "zod";
import { zDateOnly, zOptionalText, zPositiveMoney, zUuid } from "@/server/lib/schemas";

export const RECURRING_FREQUENCIES = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"] as const;

const common = {
  /** Selalu positif; arah ditentukan type. */
  amount: zPositiveMoney,
  description: z.string().trim().min(1, "Deskripsi wajib diisi").max(255, "Maksimal 255 karakter"),
  notes: zOptionalText(2000),
  frequency: z.enum(RECURRING_FREQUENCIES),
  interval: z.number().int("Interval harus bilangan bulat").min(1, "Minimal 1").max(365, "Maksimal 365").default(1),
  startDate: zDateOnly,
  endDate: zDateOnly.nullish().transform((v) => v ?? null),
};

const incomeExpense = { accountId: zUuid, categoryId: zUuid };

const incomeSchema = z.object({ type: z.literal("INCOME"), ...incomeExpense, ...common });
const expenseSchema = z.object({ type: z.literal("EXPENSE"), ...incomeExpense, ...common });
const transferSchema = z
  .object({ type: z.literal("TRANSFER"), fromAccountId: zUuid, toAccountId: zUuid, ...common })
  .refine((v) => v.fromAccountId !== v.toAccountId, {
    path: ["toAccountId"],
    message: "Akun tujuan harus berbeda dari akun asal",
  });

const recurringUnion = z.discriminatedUnion("type", [incomeSchema, expenseSchema, transferSchema]);

const endAfterStart = (v: { startDate: string; endDate: string | null }) => !v.endDate || v.endDate >= v.startDate;
const endAfterStartError = { path: ["endDate"], message: "Tanggal berakhir sebelum tanggal mulai" };

/** POST: aturan baru. `backfill` = buat juga kejadian dari startDate yang sudah lewat. */
export const createRecurringSchema = z.intersection(recurringUnion, z.object({ backfill: z.boolean().default(false) })).refine(
  endAfterStart,
  endAfterStartError,
);
export type CreateRecurringInput = z.infer<typeof createRecurringSchema>;

/** Isi aturan (tanpa backfill); type tidak bisa diubah. */
export const recurringInputSchema = recurringUnion.refine(endAfterStart, endAfterStartError);
export type RecurringInput = z.infer<typeof recurringInputSchema>;

/**
 * PATCH: hanya jeda/lanjutkan ({ isActive }) atau ganti seluruh isi aturan (+ isActive opsional).
 * Bentuk strict dicoba lebih dulu agar payload penuh jatuh ke cabang kedua.
 */
export const updateRecurringSchema = z.union([
  z.strictObject({ isActive: z.boolean() }),
  z.intersection(recurringInputSchema, z.object({ isActive: z.boolean().optional() })),
]);
export type UpdateRecurringInput = z.infer<typeof updateRecurringSchema>;
