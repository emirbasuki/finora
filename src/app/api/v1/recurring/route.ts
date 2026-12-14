import { created, ok, parseJson, withApi } from "@/server/lib/api-handler";
import { createRecurringSchema } from "@/server/modules/recurring/recurring.schema";
import { createRecurring, listRecurring } from "@/server/modules/recurring/recurring.service";

export const dynamic = "force-dynamic";

export const GET = withApi(async ({ principal }) => ok({ items: await listRecurring(principal.userId) }), {
  auth: "session-or-token",
  scopes: ["planning:read"],
});

export const POST = withApi(async ({ req, principal }) => {
  const input = await parseJson(req, createRecurringSchema);
  return created(await createRecurring(principal.userId, input));
});
