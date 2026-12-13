import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { DateOnly } from "@/lib/dates";
import { toDbDate } from "@/lib/dates";
import { money, ZERO, type Money } from "@/lib/money";
import { db } from "@/server/db";

type Client = typeof db | Prisma.TransactionClient;

/**
 * Saldo akun = Σ entry transaksi yang belum dihapus (opsional: s.d. tanggal tertentu, inklusif).
 * Saldo TIDAK pernah disimpan; fungsi ini satu-satunya sumber angka saldo.
 * Akun tanpa entry tidak muncul di Map: pakai `balanceOf()` untuk default 0.
 */
export async function getAccountBalances(
  userId: string,
  opts: { accountIds?: string[]; asOf?: DateOnly; client?: Client } = {},
): Promise<Map<string, Money>> {
  const client = opts.client ?? db;
  const asOf = opts.asOf ? Prisma.sql`AND e.transaction_date <= ${toDbDate(opts.asOf)}` : Prisma.empty;
  const accounts =
    opts.accountIds && opts.accountIds.length > 0
      ? Prisma.sql`AND e.account_id = ANY(${opts.accountIds}::uuid[])`
      : Prisma.empty;
  if (opts.accountIds && opts.accountIds.length === 0) return new Map();

  const rows = await client.$queryRaw<{ account_id: string; balance: string }[]>`
    SELECT e.account_id, SUM(e.amount)::text AS balance
    FROM transaction_entries e
    JOIN transactions t ON t.id = e.transaction_id
    WHERE e.user_id = ${userId}::uuid
      AND t.deleted_at IS NULL
      ${asOf}
      ${accounts}
    GROUP BY e.account_id`;

  return new Map(rows.map((r) => [r.account_id, money(r.balance)]));
}

export function balanceOf(balances: Map<string, Money>, accountId: string): Money {
  return balances.get(accountId) ?? ZERO;
}

/** Saldo satu akun pada tanggal tertentu (inklusif). */
export async function getAccountBalance(
  userId: string,
  accountId: string,
  asOf?: DateOnly,
  client?: Client,
): Promise<Money> {
  const balances = await getAccountBalances(userId, { accountIds: [accountId], asOf, client });
  return balanceOf(balances, accountId);
}
