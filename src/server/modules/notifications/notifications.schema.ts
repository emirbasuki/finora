import { z } from "zod";
import { zQueryBool, zUuid } from "@/server/lib/schemas";

export const listNotificationsQuery = z.object({
  unread: zQueryBool.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListNotificationsQuery = z.infer<typeof listNotificationsQuery>;

/** Tandai dibaca: daftar id, atau semua. */
export const markReadSchema = z.union([
  z.object({ ids: z.array(zUuid).min(1).max(100) }),
  z.object({ all: z.literal(true) }),
]);
export type MarkReadInput = z.infer<typeof markReadSchema>;
