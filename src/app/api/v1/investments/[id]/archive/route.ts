import { ok, parseIdParam, withApi } from "@/server/lib/api-handler";
import { setInvestmentArchived } from "@/server/modules/investments/investments.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

/** Arsipkan aset (hanya bila kuantitas 0). */
export const POST = withApi<Params>(async ({ params, principal }) =>
  ok(await setInvestmentArchived(principal.userId, parseIdParam(params.id, "Aset investasi"), true)),
);

/** Buka arsip. */
export const DELETE = withApi<Params>(async ({ params, principal }) =>
  ok(await setInvestmentArchived(principal.userId, parseIdParam(params.id, "Aset investasi"), false)),
);
