import { ok, withApi } from "@/server/lib/api-handler";
import { getProfile } from "@/server/modules/users/profile.service";

export const dynamic = "force-dynamic";

/** Profil pemanggil. Bisa dipakai iOS Shortcut untuk menguji token (scope apa pun). */
export const GET = withApi(
  async ({ principal }) => {
    const profile = await getProfile(principal.userId);
    return ok({ ...profile, authenticatedVia: principal.via });
  },
  { auth: "session-or-token" },
);
