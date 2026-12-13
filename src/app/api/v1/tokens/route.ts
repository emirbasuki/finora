import { created, ok, parseJson, withApi } from "@/server/lib/api-handler";
import { createApiTokenSchema } from "@/server/modules/api-tokens/api-tokens.schema";
import { createApiToken, listApiTokens } from "@/server/modules/api-tokens/api-tokens.service";

export const dynamic = "force-dynamic";

// Mengelola token hanya lewat sesi web: token API tidak bisa membuat token baru.
export const GET = withApi(async ({ principal }) => ok(await listApiTokens(principal.userId)));

export const POST = withApi(async ({ req, principal }) => {
  const input = await parseJson(req, createApiTokenSchema);
  return created(await createApiToken(principal.userId, input));
});
