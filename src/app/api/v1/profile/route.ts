import { ok, parseJson, withApi } from "@/server/lib/api-handler";
import { updateProfileSchema } from "@/server/modules/users/profile.schema";
import { updateProfile } from "@/server/modules/users/profile.service";

export const dynamic = "force-dynamic";

export const PATCH = withApi(async ({ req, principal }) => {
  const input = await parseJson(req, updateProfileSchema);
  return ok(await updateProfile(principal.userId, input));
});
