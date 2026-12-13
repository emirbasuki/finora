import { z } from "zod";
import { zOptionalText, zUuid } from "@/server/lib/schemas";

const name = z.string().trim().min(1, "Nama wajib diisi").max(100, "Nama maksimal 100 karakter");

export const createCategorySchema = z.object({
  name,
  kind: z.enum(["INCOME", "EXPENSE"]),
  /** Induk (hanya satu level). Kind mengikuti induk. */
  parentId: zUuid.nullish(),
  icon: zOptionalText(50),
  color: zOptionalText(20),
});
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;

export const updateCategorySchema = z
  .object({
    name,
    icon: zOptionalText(50),
    color: zOptionalText(20),
    sortOrder: z.number().int().min(0).max(10_000),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Tidak ada perubahan yang dikirim");
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;

export const listCategoriesQuery = z.object({
  kind: z.enum(["INCOME", "EXPENSE"]).optional(),
  includeArchived: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});
