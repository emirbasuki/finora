import { ok, parseQuery, withApi } from "@/server/lib/api-handler";
import { netWorthQuery } from "@/server/modules/analytics/analytics.schema";
import { getNetWorthHistory } from "@/server/modules/analytics/analytics.service";
import { powerQueryItems } from "@/server/modules/reports/power-query";

export const dynamic = "force-dynamic";

/** Dataset Power Query: riwayat net worth akhir tiap bulan. ?range=1y|3y|5y|10y (default 1y). */
export const GET = withApi(
  async ({ req, principal }) => {
    const { range } = parseQuery(req, netWorthQuery);
    const result = await getNetWorthHistory(principal.userId, { range });
    return ok(powerQueryItems(result.points, { baseCurrency: result.baseCurrency, missingRates: result.missingRates }));
  },
  { auth: "session-or-token", scopes: ["reports:read"] },
);
