import { z } from "zod";
import { zDateOnly, zMoney, zOptionalText, zUuid } from "@/server/lib/schemas";

export const createBalanceCheckSchema = z.object({
  accountId: zUuid,
  /** Tanggal saldo di aplikasi bank dilihat. Default: hari ini. */
  checkedDate: zDateOnly.optional(),
  /** Saldo asli di aplikasi bank/e-wallet (bertanda; tagihan kartu kredit negatif). */
  actualBalance: zMoney,
  /**
   * true: selisih dicatat sebagai transaksi ADJUSTMENT sehingga saldo Finora = saldo asli.
   * false: selisih dibiarkan (status UNRESOLVED) untuk dicari transaksinya dulu.
   */
  adjust: z.boolean().default(false),
  notes: zOptionalText(500),
});
export type CreateBalanceCheckInput = z.infer<typeof createBalanceCheckSchema>;

export const listBalanceChecksQuery = z.object({
  accountId: zUuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
