import { ok, parseQuery, withApi } from "@/server/lib/api-handler";
import { analyticsQuery } from "@/server/modules/analytics/analytics.schema";
import { getAnalyticsWithInsights } from "@/server/modules/insights/insights.service";

export const dynamic = "force-dynamic";

/**
 * Analitik satu bulan: ?month=YYYY-MM (default bulan ini; bulan setelah bulan ini = 400).
 * Memuat metrik kesehatan (dengan rumus & input), MoM/YoY/YTD, kategori, tabel tahunan, dan insight.
 * Angka agregat dengan scope reports:read; insight tujuan tabungan (detail perencanaan) hanya untuk sesi
 * atau token yang juga punya planning:read.
 */
export const GET = withApi(
  async ({ req, principal }) => {
    const { month } = parseQuery(req, analyticsQuery);
    const includeGoals = principal.via === "session" || principal.scopes.includes("planning:read");
    return ok(await getAnalyticsWithInsights(principal.userId, { month, includeGoals }));
  },
  { auth: "session-or-token", scopes: ["reports:read"] },
);
