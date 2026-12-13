import "server-only";
import { fromDbDate, today, toDbDate, type DateOnly } from "@/lib/dates";
import { toApiString } from "@/lib/money";
import { db } from "@/server/db";
import { Errors } from "@/server/lib/errors";
import { requireAccount } from "@/server/modules/accounts/accounts.service";
import { writeAudit } from "@/server/modules/audit/audit";
import { getAccountBalance, getAccountBalances, balanceOf } from "@/server/modules/ledger/balances";
import type { CreateBalanceCheckInput } from "./reconciliation.schema";

type Status = "MATCHED" | "ADJUSTED" | "UNRESOLVED" | "STALE";

export type BalanceCheckView = {
  id: string;
  accountId: string;
  accountName: string;
  checkedDate: DateOnly;
  actualBalance: string;
  computedBalance: string;
  /** actual − computed. Positif: ada uang masuk yang belum dicatat (atau pengeluaran tercatat berlebih). */
  difference: string;
  status: Status;
  adjustmentTransactionId: string | null;
  notes: string | null;
  createdAt: Date;
};

const include = { account: { select: { name: true } } } as const;

type Row = {
  id: string;
  accountId: string;
  checkedDate: Date;
  actualBalance: { toString(): string };
  computedBalance: { toString(): string };
  difference: { toString(): string };
  status: Status;
  adjustmentTransactionId: string | null;
  notes: string | null;
  createdAt: Date;
  account: { name: string };
};

function toView(r: Row): BalanceCheckView {
  return {
    id: r.id,
    accountId: r.accountId,
    accountName: r.account.name,
    checkedDate: fromDbDate(r.checkedDate),
    actualBalance: toApiString(r.actualBalance.toString()),
    computedBalance: toApiString(r.computedBalance.toString()),
    difference: toApiString(r.difference.toString()),
    status: r.status,
    adjustmentTransactionId: r.adjustmentTransactionId,
    notes: r.notes,
    createdAt: r.createdAt,
  };
}

/**
 * Rekonsiliasi: bandingkan saldo asli (dari aplikasi bank) dengan saldo hasil ledger
 * pada tanggal yang sama. Selisih 0 → MATCHED. Selisih ≠ 0 → ADJUSTED (dibuat transaksi
 * ADJUSTMENT sebesar selisih) atau UNRESOLVED (dibiarkan untuk dicari).
 */
export async function createBalanceCheck(userId: string, input: CreateBalanceCheckInput): Promise<BalanceCheckView> {
  const checkedDate = input.checkedDate ?? today();
  if (checkedDate > today()) throw Errors.validation("Tanggal cek saldo tidak boleh di masa depan.");

  const id = await db.$transaction(async (tx) => {
    const account = await requireAccount(tx, userId, input.accountId, { active: true });
    // Kunci baris akun: dua cek saldo bersamaan (mis. Shortcut retry) tidak boleh sama-sama
    // menghitung selisih dari saldo lama lalu membuat penyesuaian dobel.
    await tx.$queryRaw`SELECT 1 FROM accounts WHERE id = ${account.id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
    const computed = await getAccountBalance(userId, account.id, checkedDate, tx);
    const difference = input.actualBalance.minus(computed);

    let status: Status = "MATCHED";
    let adjustmentTransactionId: string | null = null;
    if (!difference.isZero()) {
      if (input.adjust) {
        const adjustment = await tx.transaction.create({
          data: {
            userId,
            type: "ADJUSTMENT",
            transactionDate: toDbDate(checkedDate),
            description: `Selisih rekonsiliasi ${account.name}`,
            notes: input.notes,
            source: "SYSTEM",
            entries: {
              create: {
                accountId: account.id,
                amount: difference.toFixed(4),
              },
            },
          },
          select: { id: true },
        });
        adjustmentTransactionId = adjustment.id;
        status = "ADJUSTED";
        // Penyesuaian mengubah saldo setelah tanggal ini: cek yang lebih baru perlu diulang.
        await tx.balanceCheck.updateMany({
          where: { userId, accountId: account.id, checkedDate: { gt: toDbDate(checkedDate) }, status: { not: "STALE" } },
          data: { status: "STALE" },
        });
      } else {
        status = "UNRESOLVED";
      }
    }

    const check = await tx.balanceCheck.create({
      data: {
        userId,
        accountId: account.id,
        checkedDate: toDbDate(checkedDate),
        actualBalance: input.actualBalance.toFixed(4),
        computedBalance: computed.toFixed(4),
        difference: difference.toFixed(4),
        status,
        adjustmentTransactionId,
        notes: input.notes,
      },
      select: { id: true },
    });
    await writeAudit(tx, {
      userId,
      entityType: "balance_check",
      entityId: check.id,
      action: "CREATE",
      after: { ...input, checkedDate, computed, difference, status },
    });
    return check.id;
  });

  const row = await db.balanceCheck.findFirstOrThrow({ where: { id, userId }, include });
  return toView(row);
}

export async function listBalanceChecks(
  userId: string,
  opts: { accountId?: string; limit?: number } = {},
): Promise<BalanceCheckView[]> {
  const rows = await db.balanceCheck.findMany({
    where: { userId, ...(opts.accountId ? { accountId: opts.accountId } : {}) },
    include,
    orderBy: [{ checkedDate: "desc" }, { createdAt: "desc" }],
    take: opts.limit ?? 20,
  });
  return rows.map(toView);
}

export type ReconciliationStatus = {
  accountId: string;
  accountName: string;
  accountType: string;
  currency: string;
  balance: string;
  lastCheck: BalanceCheckView | null;
  /** Hari sejak cek terakhir (null bila belum pernah). */
  daysSinceCheck: number | null;
  /** Perlu dicek: belum pernah, STALE, UNRESOLVED, atau > 30 hari. */
  needsAttention: boolean;
};

/** Ringkasan per akun aktif untuk halaman Rekonsiliasi. */
export async function getReconciliationOverview(userId: string): Promise<ReconciliationStatus[]> {
  const accounts = await db.account.findMany({
    where: { userId, archivedAt: null },
    select: { id: true, name: true, type: true, currency: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  const [balances, checks] = await Promise.all([
    getAccountBalances(userId, { accountIds: accounts.map((a) => a.id) }),
    db.balanceCheck.findMany({
      where: { userId, accountId: { in: accounts.map((a) => a.id) } },
      include,
      orderBy: [{ checkedDate: "desc" }, { createdAt: "desc" }],
      distinct: ["accountId"],
    }),
  ]);
  const lastByAccount = new Map(checks.map((c) => [c.accountId, toView(c)]));
  const now = today();

  return accounts.map((a) => {
    const lastCheck = lastByAccount.get(a.id) ?? null;
    const daysSinceCheck = lastCheck
      ? Math.round((Date.parse(now) - Date.parse(lastCheck.checkedDate)) / 86_400_000)
      : null;
    return {
      accountId: a.id,
      accountName: a.name,
      accountType: a.type,
      currency: a.currency,
      balance: toApiString(balanceOf(balances, a.id)),
      lastCheck,
      daysSinceCheck,
      needsAttention:
        !lastCheck || lastCheck.status === "STALE" || lastCheck.status === "UNRESOLVED" || (daysSinceCheck ?? 0) > 30,
    };
  });
}
