import { ok, parseQuery, withApi } from "@/server/lib/api-handler";
import { dashboardQuery } from "@/server/modules/dashboard/dashboard.schema";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";

export const dynamic = "force-dynamic";

/**
 * Ringkasan dashboard: ?period=today|this_week|this_month|this_year|custom&from=&to=
 * `recent` (detail transaksi) hanya disertakan untuk sesi web atau token yang juga punya
 * scope transactions:read; scope reports:read saja hanya mendapat angka agregat.
 */
export const GET = withApi(
  async ({ req, principal }) => {
    const includeRecent = principal.via === "session" || principal.scopes.includes("transactions:read");
    return ok(await getDashboard(principal.userId, parseQuery(req, dashboardQuery), { includeRecent }));
  },
  { auth: "session-or-token", scopes: ["reports:read"] },
);
