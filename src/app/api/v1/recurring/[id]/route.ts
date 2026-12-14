import { noContent, ok, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { updateRecurringSchema } from "@/server/modules/recurring/recurring.schema";
import { deleteRecurring, getRecurring, updateRecurring } from "@/server/modules/recurring/recurring.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

export const GET = withApi<Params>(
  async ({ params, principal }) => ok(await getRecurring(principal.userId, parseIdParam(params.id, "Transaksi berulang"))),
  { auth: "session-or-token", scopes: ["planning:read"] },
);

/** { isActive } saja = jeda/lanjutkan; payload lengkap = ganti isi aturan. */
export const PATCH = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Transaksi berulang");
  const input = await parseJson(req, updateRecurringSchema);
  return ok(await updateRecurring(principal.userId, id, input));
});

/** Transaksi yang sudah dibuat tetap ada. */
export const DELETE = withApi<Params>(async ({ params, principal }) => {
  await deleteRecurring(principal.userId, parseIdParam(params.id, "Transaksi berulang"));
  return noContent();
});
