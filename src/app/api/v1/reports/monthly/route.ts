import { ok, parseQuery, withApi } from "@/server/lib/api-handler";
import { getMonthlySeries } from "@/server/modules/analytics/analytics.service";
import { monthRangeQuery, POWER_QUERY_MAX_MONTHS } from "@/server/modules/reports/reports.schema";
import { resolveMonthSpan } from "@/server/modules/reports/reports.service";
import { powerQueryItems } from "@/server/modules/reports/power-query";

export const dynamic = "force-dynamic";

/**
 * Dataset Power Query: arus kas dan kekayaan per bulan. ?from=YYYY-MM&to=YYYY-MM (default 12 bulan, maks 120).
 * Bentuk datar { data: { items, nextCursor } }; `month` = tanggal 1 (ISO) agar terbaca sebagai tanggal.
 */
export const GET = withApi(
  async ({ req, principal }) => {
    const { from, to } = resolveMonthSpan(parseQuery(req, monthRangeQuery), POWER_QUERY_MAX_MONTHS);
    const series = await getMonthlySeries(principal.userId, { from, to });
    return ok(
      powerQueryItems(
        series.rows.map((r) => ({ ...r, month: `${r.month}-01` })),
        { baseCurrency: series.baseCurrency, missingRates: series.missingRates },
      ),
    );
  },
  { auth: "session-or-token", scopes: ["reports:read"] },
);
