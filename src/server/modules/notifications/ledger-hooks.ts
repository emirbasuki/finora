import "server-only";
import type { DateOnly } from "@/lib/dates";
import { logger } from "@/server/lib/logger";
import { evaluateBudgetAlerts } from "@/server/modules/budgets/budgets.service";

/**
 * Titik sambung "setelah buku besar berubah" (transaksi dibuat/diubah/dihapus/dipulihkan).
 * Modul transaksi hanya memanggil onLedgerChanged; evaluasi yang bergantung pada transaksi
 * didaftarkan di `hooks` di bawah (peringatan budget). File ini tidak boleh
 * diimpor oleh modul yang diimpor transactions.service (hindari siklus).
 */
type LedgerHook = (userId: string, dates: DateOnly[]) => Promise<void>;

const hooks: LedgerHook[] = [
  (userId, dates) => evaluateBudgetAlerts(userId, { affectedDates: dates }).then(() => undefined),
];

/** Dipanggil setelah commit. Error ditelan + dicatat: gagal notifikasi tidak boleh menggagalkan transaksi. */
export async function onLedgerChanged(userId: string, dates: DateOnly[]): Promise<void> {
  for (const hook of hooks) {
    try {
      await hook(userId, dates);
    } catch (err) {
      logger.error({ err, userId }, "hook onLedgerChanged gagal");
    }
  }
}
