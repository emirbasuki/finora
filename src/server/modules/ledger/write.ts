import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { toDbDate, type DateOnly } from "@/lib/dates";
import type { Money } from "@/lib/money";

type Tx = Prisma.TransactionClient;
export type TxSource = "MANUAL" | "SHORTCUT" | "RECURRING" | "IMPORT" | "SYSTEM";

/**
 * Rekonsiliasi yang dicek pada/after tanggal perubahan tidak lagi bisa dipercaya: tandai STALE
 * agar pengguna mengecek ulang saldo akun tersebut.
 */
export async function markChecksStale(tx: Tx, userId: string, accountIds: Iterable<string>, fromDate: DateOnly) {
  const ids = [...new Set(accountIds)];
  if (ids.length === 0) return;
  await tx.balanceCheck.updateMany({
    where: {
      userId,
      accountId: { in: ids },
      checkedDate: { gte: toDbDate(fromDate) },
      status: { not: "STALE" },
    },
    data: { status: "STALE" },
  });
}

export type LedgerEntryInput = { accountId: string; categoryId: string | null; amount: Money };

/**
 * Menulis satu transaksi ledger mentah (tanpa validasi bisnis; pemanggil yang memvalidasi).
 * Dipakai modul yang mengelola transaksinya sendiri (mis. utang). Wajib dipanggil di dalam $transaction.
 */
export async function writeLedgerTransaction(
  tx: Tx,
  input: {
    userId: string;
    type: "DEBT" | "INCOME" | "EXPENSE" | "INVESTMENT";
    date: DateOnly;
    description: string;
    source: TxSource;
    parentId?: string | null;
    idempotencyKey?: string | null;
    entries: LedgerEntryInput[];
  },
): Promise<string> {
  const created = await tx.transaction.create({
    data: {
      userId: input.userId,
      type: input.type,
      transactionDate: toDbDate(input.date),
      description: input.description,
      source: input.source,
      parentId: input.parentId ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      entries: {
        create: input.entries.map((e) => ({
          accountId: e.accountId,
          categoryId: e.categoryId,
          amount: e.amount.toFixed(4),
        })),
      },
    },
    select: { id: true },
  });
  await markChecksStale(
    tx,
    input.userId,
    input.entries.map((e) => e.accountId),
    input.date,
  );
  return created.id;
}
