import "server-only";
import type { DateOnly, YearMonth } from "@/lib/dates";
import { today as todayFn } from "@/lib/dates";
import { db } from "@/server/db";
import { getAnalyticsBundle } from "@/server/modules/analytics/analytics.service";
import { listGoals } from "@/server/modules/goals/goals.service";
import { notify, type NotificationItem } from "@/server/modules/notifications/notifications.service";
import { buildInsightContext, runRules } from "./insights.calculations";
import { INSIGHT_RULES } from "./rules";
import type { AnalyticsWithInsights, InsightContext } from "./insights.types";

export type * from "./insights.types";

/** Batas kolom notifications.dedupe_key. */
const DEDUPE_KEY_MAX = 150;

type InsightQuery = {
  month?: YearMonth;
  now?: DateOnly;
  /**
   * Sertakan insight tujuan tabungan (nama, terkumpul, kekurangan). Detail tujuan adalah data perencanaan:
   * token API hanya mendapatkannya bila juga punya scope planning:read. Default true (sesi web, job).
   */
  includeGoals?: boolean;
};

async function loadContext(userId: string, q: InsightQuery) {
  const now = q.now ?? todayFn();
  const bundle = await getAnalyticsBundle(userId, { month: q.month, now });
  const goals = q.includeGoals === false ? [] : await listGoals(userId, { today: now });
  const ctx: InsightContext = buildInsightContext({
    today: now,
    data: bundle.data,
    flows: bundle.raw.flows,
    snapshots: bundle.raw.snapshots,
    goals,
  });
  return { data: bundle.data, ctx };
}

/** Analitik bulanan + insight (konteks dibangun sekali). Bentuk respons GET /api/v1/analytics. */
export async function getAnalyticsWithInsights(
  userId: string,
  q: InsightQuery = {},
): Promise<AnalyticsWithInsights> {
  const { data, ctx } = await loadContext(userId, q);
  return { ...data, insights: data.hasData ? runRules(INSIGHT_RULES, ctx) : [] };
}

/**
 * Notifikasi INSIGHT untuk aturan bertanda notify (monthly-deficit, category-spike) berbasis bulan yang sudah selesai.
 * Idempoten: dedupeKey "insight:<key>" memuat bulan, jadi satu notifikasi per kejadian per bulan.
 * Mengembalikan jumlah notifikasi baru.
 */
export async function evaluateInsightNotifications(userId: string, opts: { today?: DateOnly } = {}): Promise<number> {
  const { data, ctx } = await loadContext(userId, { now: opts.today });
  if (!data.hasData) return 0;
  const items: NotificationItem[] = runRules(INSIGHT_RULES, ctx, { onlyNotify: true }).map((i) => ({
    type: "INSIGHT",
    title: i.title,
    body: i.body,
    dedupeKey: `insight:${i.key}`.slice(0, DEDUPE_KEY_MAX),
    data: { href: "/analytics", ruleId: i.ruleId },
  }));
  return notify(db, userId, items);
}
