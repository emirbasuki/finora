import { z } from "zod";
import { noContent, withApi } from "@/server/lib/api-handler";
import { Errors } from "@/server/lib/errors";
import { revokeSession } from "@/server/modules/users/sessions.service";

export const dynamic = "force-dynamic";

/** Mencabut sesi di perangkat lain. Hanya lewat sesi web, bukan token API. */
export const DELETE = withApi<{ id: string }>(async ({ params, principal }) => {
  if (principal.via !== "session") throw Errors.forbidden();
  const id = z.uuid().safeParse(params.id);
  if (!id.success) throw Errors.notFound("Sesi");
  await revokeSession(principal.userId, id.data, principal.sessionId);
  return noContent();
});
