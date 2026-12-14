import { ok, parseQuery, withApi } from "@/server/lib/api-handler";
import { getCategoryMonthly } from "@/server/modules/analytics/analytics.service";
import { powerQueryItems } from "@/server/modules/reports/power-query";
import { monthRangeQuery, POWER_QUERY_MAX_MONTHS } from "@/server/modules/reports/reports.schema";
import { resolveMonthSpan } from "@/server/modules/reports/reports.service";

export const dynamic = "force-dynamic";

/** Dataset Power Query: total per bulan per kategori induk. ?from=YYYY-MM&to=YYYY-MM (default 12 bulan, maks 120). */
export const GET = withApi(
  async ({ req, principal }) => {
    const { from, to } = resolveMonthSpan(parseQuery(req, monthRangeQuery), POWER_QUERY_MAX_MONTHS);
    const result = await getCategoryMonthly(principal.userId, { from, to });
    return ok(
      powerQueryItems(
        result.rows.map((r) => ({ ...r, month: `${r.month}-01` })),
        { baseCurrency: result.baseCurrency, missingRates: result.missingRates },
      ),
    );
  },
  { auth: "session-or-token", scopes: ["reports:read"] },
);
