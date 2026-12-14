import { z } from "zod";
import { zDateOnly, zOptionalText, zPositiveMoney, zUuid } from "@/server/lib/schemas";

const name = z.string().trim().min(1, "Nama wajib diisi").max(100, "Maksimal 100 karakter");

export const createGoalSchema = z.object({
  name,
  targetAmount: zPositiveMoney,
  deadline: zDateOnly.nullish().transform((v) => v ?? null),
  description: zOptionalText(2000),
  /** Akun tempat dana tujuan ini disimpan (opsional, wajib mata uang dasar). */
  linkedAccountId: zUuid.nullish().transform((v) => v ?? null),
});
export type CreateGoalInput = z.infer<typeof createGoalSchema>;

/** PATCH parsial. status hanya ACTIVE/CANCELLED; ACHIEVED ditentukan otomatis dari jumlah terkumpul. */
export const updateGoalSchema = z
  .object({
    name: name.optional(),
    targetAmount: zPositiveMoney.optional(),
    deadline: zDateOnly.nullable().optional(),
    description: zOptionalText(2000).optional(),
    linkedAccountId: zUuid.nullable().optional(),
    status: z.enum(["ACTIVE", "CANCELLED"]).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Tidak ada yang diubah");
export type UpdateGoalInput = z.infer<typeof updateGoalSchema>;

export const GOAL_DIRECTIONS = ["DEPOSIT", "WITHDRAWAL"] as const;

export const contributionSchema = z
  .object({
    direction: z.enum(GOAL_DIRECTIONS),
    /** Selalu positif; arah ditentukan direction. */
    amount: zPositiveMoney,
    /** Kosong = hari ini. */
    date: zDateOnly.optional(),
    notes: zOptionalText(500),
    /** false = hanya pencatatan; true = juga membuat transfer antar akun. */
    withTransfer: z.boolean().default(false),
    /** Akun lawan transfer: sumber dana (setoran) atau tujuan dana (penarikan). */
    counterAccountId: zUuid.nullish().transform((v) => v ?? null),
  })
  .superRefine((v, ctx) => {
    if (v.withTransfer && !v.counterAccountId) {
      ctx.addIssue({ code: "custom", path: ["counterAccountId"], message: "Pilih akun lawan untuk transfer" });
    }
  });
export type ContributionInput = z.infer<typeof contributionSchema>;
