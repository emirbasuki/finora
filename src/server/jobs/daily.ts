import "server-only";
import { cache } from "react";
import { today as todayFn, toDbDate, type DateOnly } from "@/lib/dates";
import { db } from "@/server/db";
import { logger } from "@/server/lib/logger";
import { evaluateBudgetAlerts } from "@/server/modules/budgets/budgets.service";
import { evaluateDebtDue } from "@/server/modules/debts/debts.service";
import { evaluateInsightNotifications } from "@/server/modules/insights/insights.service";
import { runRecurringForUser, type RecurringRunResult } from "@/server/modules/recurring/recurring.service";

/**
 * Job harian per pengguna. Urutan: transaksi berulang → peringatan budget → jatuh tempo utang → insight.
 * Semua langkah idempoten, jadi aman dipanggil cron dan lazy dari halaman.
 */
export type UserJobsResult = { recurring: RecurringRunResult };

export async function runUserJobs(
  userId: string,
  opts: { today?: DateOnly; maxRecurringPerRule?: number } = {},
): Promise<UserJobsResult> {
  const today = opts.today ?? todayFn();
  let recurring: RecurringRunResult = { created: 0, paused: 0, failed: 0, rules: [] };
  try {
    recurring = await runRecurringForUser(userId, { today, maxPerRule: opts.maxRecurringPerRule });
  } catch (err) {
    // Langkah berikutnya (budget, utang) tetap dijalankan walau transaksi berulang gagal.
    logger.error({ err, userId }, "job transaksi berulang gagal");
    recurring.failed += 1;
  }
  try {
    await evaluateBudgetAlerts(userId, { today });
  } catch (err) {
    // Gagal notifikasi tidak boleh menghentikan langkah job berikutnya.
    logger.error({ err, userId }, "evaluasi peringatan budget gagal");
  }
  try {
    await evaluateDebtDue(userId, { today });
  } catch (err) {
    logger.error({ err, userId }, "evaluasi jatuh tempo utang gagal");
  }
  try {
    // Insight bulanan (defisit, lonjakan kategori) dari bulan yang sudah selesai; gagal tidak boleh menggagalkan job.
    await evaluateInsightNotifications(userId, { today });
  } catch (err) {
    logger.error({ err, userId }, "evaluasi insight gagal");
  }
  return { recurring };
}

export type DailyJobsSummary = { users: number; failed: number; recurringCreated: number; recurringPaused: number };

/** Dipanggil cron: semua pengguna; kegagalan satu pengguna tidak menghentikan yang lain. */
export async function runDailyJobs(opts: { today?: DateOnly } = {}): Promise<DailyJobsSummary> {
  const users = await db.user.findMany({ select: { id: true }, orderBy: { createdAt: "asc" } });
  const summary: DailyJobsSummary = { users: users.length, failed: 0, recurringCreated: 0, recurringPaused: 0 };
  for (const user of users) {
    try {
      const r = await runUserJobs(user.id, opts);
      summary.recurringCreated += r.recurring.created;
      summary.recurringPaused += r.recurring.paused;
    } catch (err) {
      summary.failed += 1;
      logger.error({ err, userId: user.id }, "job harian gagal untuk pengguna");
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Lazy: dipanggil dari layout/halaman agar data terbarui walau cron belum jalan
// ---------------------------------------------------------------------------

const THROTTLE_MS = 15 * 60 * 1000;
/**
 * Jalur lazy menahan render halaman: batasi catch-up per aturan. Sisanya diselesaikan cron,
 * kunjungan berikutnya, atau tombol "Jalankan sekarang".
 */
const LAZY_MAX_PER_RULE = 31;
const lastChecked = new Map<string, number>();
/** Hari terakhir job penuh (termasuk peringatan budget, jatuh tempo utang, dan insight) dijalankan per pengguna. */
const lastFullRun = new Map<string, DateOnly>();

async function ensure(userId: string): Promise<void> {
  const today = todayFn();
  const key = `${userId}:${today}`;
  const last = lastChecked.get(key);
  if (last !== undefined && Date.now() - last < THROTTLE_MS) return;
  lastChecked.set(key, Date.now());
  // Buang kunci hari-hari lalu agar Map tidak tumbuh.
  if (lastChecked.size > 1000) {
    for (const k of lastChecked.keys()) if (!k.endsWith(`:${today}`)) lastChecked.delete(k);
  }
  try {
    // Sekali per hari per pengguna: job penuh, agar peringatan jatuh tempo utang & budget tetap muncul
    // walau tanpa cron (mis. di lokal). Selebihnya cukup pre-check murah lewat indeks
    // (user_id, is_active, next_run_date) dan jalankan hanya bila ada transaksi berulang jatuh tempo.
    if (lastFullRun.get(userId) !== today) {
      const r = await runUserJobs(userId, { today, maxRecurringPerRule: LAZY_MAX_PER_RULE });
      // Ditandai selesai hanya bila tidak ada langkah yang gagal, agar dicoba lagi setelah throttle.
      if (r.recurring.failed === 0) lastFullRun.set(userId, today);
      return;
    }
    const due = await db.recurringTransaction.count({
      where: { userId, isActive: true, nextRunDate: { lte: toDbDate(today) } },
    });
    if (due > 0) await runUserJobs(userId, { today, maxRecurringPerRule: LAZY_MAX_PER_RULE });
  } catch (err) {
    // Gagal job tidak boleh merusak render halaman.
    logger.error({ err, userId }, "ensureUserJobs gagal");
  }
}

/** Satu pemanggilan per request (cache React) + throttle antar request. Tidak pernah melempar. */
export const ensureUserJobs = cache(ensure);
