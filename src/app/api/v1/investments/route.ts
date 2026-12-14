import { created, ok, parseJson, parseQuery, withApi } from "@/server/lib/api-handler";
import { createInvestmentSchema, portfolioQuery } from "@/server/modules/investments/investments.schema";
import { createInvestment, listPortfolio } from "@/server/modules/investments/investments.service";

export const dynamic = "force-dynamic";

/** Portofolio pada ?asOf=YYYY-MM-DD (default hari ini); ?includeArchived=true menyertakan aset yang diarsipkan. */
export const GET = withApi(async ({ req, principal }) => ok(await listPortfolio(principal.userId, parseQuery(req, portfolioQuery))), {
  auth: "session-or-token",
  scopes: ["investments:read"],
});

/** Buat aset di akun bertipe INVESTMENT (mata uang mengikuti akun). */
export const POST = withApi(async ({ req, principal }) => {
  const input = await parseJson(req, createInvestmentSchema);
  return created(await createInvestment(principal.userId, input));
});
