import { created, ok, parseJson, parseQuery, withApi } from "@/server/lib/api-handler";
import { createTransactionSchema, listTransactionsQuery } from "@/server/modules/transactions/transactions.schema";
import { createTransaction, listTransactions } from "@/server/modules/transactions/transactions.service";

export const dynamic = "force-dynamic";

/** Daftar transaksi dengan filter, pencarian, urutan, dan paginasi. */
export const GET = withApi(
  async ({ req, principal }) => ok(await listTransactions(principal.userId, parseQuery(req, listTransactionsQuery))),
  { auth: "session-or-token", scopes: ["transactions:read"] },
);

/**
 * Catat transaksi. Dengan idempotencyKey yang sudah pernah dipakai, transaksi lama
 * dikembalikan (200, replayed: true) alih-alih dibuat ulang.
 */
export const POST = withApi(
  async ({ req, principal }) => {
    const input = await parseJson(req, createTransactionSchema);
    const result = await createTransaction(principal.userId, input, {
      source: principal.via === "token" ? "SHORTCUT" : "MANUAL",
    });
    return result.replayed ? ok(result) : created(result);
  },
  { auth: "session-or-token", scopes: ["transactions:write"] },
);
