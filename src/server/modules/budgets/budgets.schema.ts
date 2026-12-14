import { z } from "zod";
import { zDateOnly, zPositiveMoney, zQueryBool, zUuid } from "@/server/lib/schemas";

export const BUDGET_PERIOD_TYPES = ["WEEKLY", "MONTHLY", "CUSTOM"] as const;

const budgetCategory = z.object({
  categoryId: zUuid,
  /** Batas khusus kategori ini (opsional). */
  amount: zPositiveMoney.nullish().transform((v) => v ?? null),
});

/** Isi budget lengkap. PATCH mengganti seluruh isi (termasuk daftar kategori). */
export const budgetInputSchema = z
  .object({
    name: z.string().trim().min(1, "Nama wajib diisi").max(100, "Maksimal 100 karakter"),
    periodType: z.enum(BUDGET_PERIOD_TYPES),
    startDate: zDateOnly,
    endDate: zDateOnly.nullish().transform((v) => v ?? null),
    amount: zPositiveMoney,
    /** Kosong = ikut pengaturan profil (default 80%). */
    alertThresholdPct: z
      .number()
      .int("Ambang harus bilangan bulat")
      .min(1, "Minimal 1%")
      .max(100, "Maksimal 100%")
      .optional(),
    isRepeating: z.boolean().default(true),
    categories: z.array(budgetCategory).min(1, "Pilih minimal satu kategori").max(50, "Maksimal 50 kategori"),
  })
  .superRefine((v, ctx) => {
    if (v.periodType === "CUSTOM" && !v.endDate) {
      ctx.addIssue({ code: "custom", path: ["endDate"], message: "Periode khusus wajib punya tanggal berakhir" });
    }
    if (v.endDate && v.endDate < v.startDate) {
      ctx.addIssue({ code: "custom", path: ["endDate"], message: "Tanggal berakhir sebelum tanggal mulai" });
    }
    if (v.periodType === "MONTHLY" && Number(v.startDate.slice(8, 10)) > 28) {
      ctx.addIssue({
        code: "custom",
        path: ["startDate"],
        message: "Budget bulanan harus mulai pada tanggal 1–28 agar periodenya konsisten",
      });
    }
    const ids = v.categories.map((c) => c.categoryId);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", path: ["categories"], message: "Kategori tidak boleh dobel" });
    }
  })
  // Periode khusus hanya berlaku sekali.
  .transform((v) => ({ ...v, isRepeating: v.periodType === "CUSTOM" ? false : v.isRepeating }));
export type BudgetInput = z.infer<typeof budgetInputSchema>;

export const createBudgetSchema = budgetInputSchema;
export const updateBudgetSchema = budgetInputSchema;

/** ?date= (periode yang memuat tanggal itu), ?archived=true (sertakan arsip). */
export const budgetQuerySchema = z.object({
  date: zDateOnly.optional(),
  archived: zQueryBool.optional(),
});
export type BudgetQuery = z.infer<typeof budgetQuerySchema>;
