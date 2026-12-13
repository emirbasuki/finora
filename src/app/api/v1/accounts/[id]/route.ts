import { noContent, ok, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { updateAccountSchema } from "@/server/modules/accounts/accounts.schema";
import { deleteAccount, getAccount, updateAccount } from "@/server/modules/accounts/accounts.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

export const GET = withApi<Params>(
  async ({ params, principal }) => ok(await getAccount(principal.userId, parseIdParam(params.id, "Akun"))),
  { auth: "session-or-token", scopes: ["accounts:read"] },
);

export const PATCH = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Akun");
  const input = await parseJson(req, updateAccountSchema);
  return ok(await updateAccount(principal.userId, id, input));
});

/** Hapus permanen (hanya akun tanpa riwayat). Akun dengan riwayat: POST /archive. */
export const DELETE = withApi<Params>(async ({ params, principal }) => {
  await deleteAccount(principal.userId, parseIdParam(params.id, "Akun"));
  return noContent();
});
