import { z } from "zod";
import { compareDates } from "@/lib/dates";
import { Decimal, type Money } from "@/lib/money";
import { zCurrency, zDateOnly, zNonNegativeMoney, zOptionalText, zPositiveMoney, zUuid } from "@/server/lib/schemas";

export const DEBT_KINDS = ["PAYABLE", "RECEIVABLE"] as const;
export const MAX_INSTALLMENTS = 360;

const counterparty = z.string().trim().min(1, "Nama pihak wajib diisi").max(100, "Maksimal 100 karakter");

/** Bunga per tahun dalam persen: string desimal 0–100, maksimal 4 angka desimal ("12.5"). */
const INTEREST_PATTERN = /^\d{1,3}(\.\d{1,4})?$/;

export const zInterestRate = z
  .string()
  .trim()
  // Satu pengecekan: Zod 4 tetap menjalankan refine walau regex gagal, jadi Decimal tidak boleh dibuat dari teks bebas.
  .refine((v) => INTEREST_PATTERN.test(v) && new Decimal(v).lte(100), "Bunga harus angka desimal 0–100 (maks. 4 desimal), mis. 12.5")
  .transform((v): Money => new Decimal(v));

const flatSchedule = z.object({
  type: z.literal("FLAT"),
  count: z.number().int("Jumlah cicilan harus bilangan bulat").min(1, "Minimal 1 cicilan").max(MAX_INSTALLMENTS, `Maksimal ${MAX_INSTALLMENTS} cicilan`),
  firstDueDate: zDateOnly,
});

const manualSchedule = z.object({
  type: z.literal("MANUAL"),
  items: z
    .array(z.object({ dueDate: zDateOnly, amount: zPositiveMoney }))
    .min(1, "Minimal 1 cicilan")
    .max(MAX_INSTALLMENTS, `Maksimal ${MAX_INSTALLMENTS} cicilan`),
});

/** Jadwal cicilan: FLAT (dihitung dari pokok & bunga) atau MANUAL (diisi sendiri). */
export const scheduleSchema = z.discriminatedUnion("type", [flatSchedule, manualSchedule]);
export type ScheduleInput = z.infer<typeof scheduleSchema>;

export const createDebtSchema = z
  .object({
    kind: z.enum(DEBT_KINDS),
    counterparty,
    description: zOptionalText(2000),
    principal: zPositiveMoney,
    /** Kosong = mata uang dasar (atau mata uang akun pencairan). */
    currency: zCurrency.nullish().transform((v) => v ?? null),
    interestRate: zInterestRate.nullish().transform((v) => v ?? null),
    /** Kosong = hari ini. */
    startDate: zDateOnly.optional(),
    dueDate: zDateOnly.nullish().transform((v) => v ?? null),
    /** Akun tempat uang pinjaman masuk (utang) / keluar (piutang). Kosong = tanpa arus kas. */
    disbursementAccountId: zUuid.nullish().transform((v) => v ?? null),
    schedule: scheduleSchema.nullish().transform((v) => v ?? null),
  })
  .superRefine((v, ctx) => {
    if (v.startDate && v.dueDate && compareDates(v.dueDate, v.startDate) < 0) {
      ctx.addIssue({ code: "custom", path: ["dueDate"], message: "Jatuh tempo tidak boleh sebelum tanggal mulai" });
    }
    if (v.startDate && v.schedule) checkScheduleDates(v.schedule, v.startDate, ctx, ["schedule"]);
  });
export type CreateDebtInput = z.infer<typeof createDebtSchema>;

/** Menolak jadwal yang jatuh tempo sebelum utang dimulai. */
export function checkScheduleDates(
  schedule: ScheduleInput,
  startDate: string,
  ctx: z.RefinementCtx,
  path: (string | number)[],
) {
  if (schedule.type === "FLAT") {
    if (compareDates(schedule.firstDueDate, startDate as never) < 0) {
      ctx.addIssue({ code: "custom", path: [...path, "firstDueDate"], message: "Cicilan pertama tidak boleh sebelum tanggal mulai" });
    }
    return;
  }
  schedule.items.forEach((item, i) => {
    if (compareDates(item.dueDate, startDate as never) < 0) {
      ctx.addIssue({ code: "custom", path: [...path, "items", i, "dueDate"], message: "Jatuh tempo tidak boleh sebelum tanggal mulai" });
    }
  });
}

/** PATCH parsial. principal/startDate/disbursementAccountId hanya bisa diubah sebelum ada pembayaran. */
export const updateDebtSchema = z
  .object({
    counterparty: counterparty.optional(),
    description: zOptionalText(2000).optional(),
    interestRate: zInterestRate.nullable().optional(),
    dueDate: zDateOnly.nullable().optional(),
    principal: zPositiveMoney.optional(),
    startDate: zDateOnly.optional(),
    disbursementAccountId: zUuid.nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Tidak ada yang diubah");
export type UpdateDebtInput = z.infer<typeof updateDebtSchema>;

/** WRITTEN_OFF = dihapusbukukan (dikeluarkan dari kekayaan); ACTIVE = buka kembali. */
export const debtStatusSchema = z.object({ status: z.enum(["ACTIVE", "WRITTEN_OFF"]) });
export type DebtStatusInput = z.infer<typeof debtStatusSchema>;

export const replaceInstallmentsSchema = scheduleSchema;

export const debtPaymentSchema = z
  .object({
    /** Akun asal pembayaran (utang) / tujuan penerimaan (piutang). */
    accountId: zUuid,
    /** Kosong = hari ini. */
    paymentDate: zDateOnly.optional(),
    principalAmount: zNonNegativeMoney.default(() => new Decimal(0)),
    interestAmount: zNonNegativeMoney.default(() => new Decimal(0)),
    installmentId: zUuid.nullish().transform((v) => v ?? null),
    notes: zOptionalText(500),
  })
  .refine((v) => v.principalAmount.gt(0) || v.interestAmount.gt(0), {
    path: ["principalAmount"],
    message: "Isi pokok atau bunga (total harus lebih dari 0)",
  });
export type DebtPaymentInput = z.infer<typeof debtPaymentSchema>;
