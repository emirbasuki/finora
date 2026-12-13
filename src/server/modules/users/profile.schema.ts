import { z } from "zod";

export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(1, "Nama wajib diisi").max(80, "Nama maksimal 80 karakter"),
    emergencyFundTargetMonths: z.number().int().min(1).max(60),
    budgetAlertThresholdPct: z.number().int().min(1).max(100),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Tidak ada perubahan yang dikirim");

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
