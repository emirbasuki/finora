import { ok, parseQuery, withApi } from "@/server/lib/api-handler";
import { netWorthQuery } from "@/server/modules/analytics/analytics.schema";
import { getNetWorthHistory } from "@/server/modules/analytics/analytics.service";

export const dynamic = "force-dynamic";

/** Riwayat net worth akhir tiap bulan: ?range=1y|3y|5y|10y (default 1y). */
export const GET = withApi(
  async ({ req, principal }) => {
    const { range } = parseQuery(req, netWorthQuery);
    return ok(await getNetWorthHistory(principal.userId, { range }));
  },
  { auth: "session-or-token", scopes: ["reports:read"] },
);
