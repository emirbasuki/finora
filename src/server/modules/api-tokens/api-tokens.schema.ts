import { z } from "zod";
import { API_SCOPE_KEYS } from "./scopes";

export const MAX_TOKENS_PER_USER = 20;

export const createApiTokenSchema = z.object({
  name: z.string().trim().min(1, "Nama wajib diisi").max(60, "Nama maksimal 60 karakter"),
  scopes: z
    .array(z.enum(API_SCOPE_KEYS))
    .min(1, "Pilih minimal satu hak akses")
    .transform((s) => [...new Set(s)]),
  /** Masa berlaku dalam hari; null = tidak kedaluwarsa. */
  expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365), z.null()]).default(365),
});

export type CreateApiTokenInput = z.infer<typeof createApiTokenSchema>;
