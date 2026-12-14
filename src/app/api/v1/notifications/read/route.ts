import { ok, parseJson, withApi } from "@/server/lib/api-handler";
import { markReadSchema } from "@/server/modules/notifications/notifications.schema";
import { markRead } from "@/server/modules/notifications/notifications.service";

export const dynamic = "force-dynamic";

/** Body: { ids: [...] } atau { all: true }. */
export const POST = withApi(async ({ req, principal }) => {
  const input = await parseJson(req, markReadSchema);
  return ok({ updated: await markRead(principal.userId, input) });
});
