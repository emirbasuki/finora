import { created, ok, parseJson, parseQuery, withApi } from "@/server/lib/api-handler";
import { createAccountSchema, listAccountsQuery } from "@/server/modules/accounts/accounts.schema";
import { createAccount, listAccounts, summarizeAccounts } from "@/server/modules/accounts/accounts.service";

export const dynamic = "force-dynamic";

/** Daftar akun + saldo. Bisa dipakai token (accounts:read) untuk pilihan akun di Shortcut. */
export const GET = withApi(
  async ({ req, principal }) => {
    const { includeArchived } = parseQuery(req, listAccountsQuery);
    const accounts = await listAccounts(principal.userId, { includeArchived });
    return ok({ accounts, summary: summarizeAccounts(accounts) });
  },
  { auth: "session-or-token", scopes: ["accounts:read"] },
);

export const POST = withApi(async ({ req, principal }) => {
  const input = await parseJson(req, createAccountSchema);
  return created(await createAccount(principal.userId, input));
});
