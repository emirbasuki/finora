import { ok, parseQuery, withApi } from "@/server/lib/api-handler";
import { listNotificationsQuery } from "@/server/modules/notifications/notifications.schema";
import { listNotifications } from "@/server/modules/notifications/notifications.service";

export const dynamic = "force-dynamic";

/** Notifikasi milik pengguna (terbaru dulu) + jumlah yang belum dibaca. */
export const GET = withApi(async ({ req, principal }) => {
  const q = parseQuery(req, listNotificationsQuery);
  return ok(await listNotifications(principal.userId, q));
});
