import { z } from "zod";
import { noContent, withApi } from "@/server/lib/api-handler";
import { Errors } from "@/server/lib/errors";
import { revokeApiToken } from "@/server/modules/api-tokens/api-tokens.service";

export const dynamic = "force-dynamic";

export const DELETE = withApi<{ id: string }>(async ({ params, principal }) => {
  const id = z.uuid().safeParse(params.id);
  if (!id.success) throw Errors.notFound("Token");
  await revokeApiToken(principal.userId, id.data);
  return noContent();
});
