import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { today, toDbDate, type DateOnly } from "@/lib/dates";
import { toApiString, ZERO, type Money } from "@/lib/money";
import { db } from "@/server/db";
import { Errors } from "@/server/lib/errors";
import { writeAudit } from "@/server/modules/audit/audit";
import { balanceOf, getAccountBalances } from "@/server/modules/ledger/balances";
import {
  isLiabilityType,
  type AccountTypeValue,
  type CreateAccountInput,
  type UpdateAccountInput,
} from "./accounts.schema";

/** Kunci idempotensi transaksi saldo awal; dipakai juga untuk mengizinkan hapus permanen. */
export const openingKey = (accountId: string) => `opening:${accountId}`;

export type AccountView = {
  id: string;
  name: string;
  type: AccountTypeValue;
  currency: string;
  institution: string | null;
  isLiability: boolean;
  isLiquid: boolean;
  includeInNetWorth: boolean;
  color: string | null;
  icon: string | null;
  sortOrder: number;
  archivedAt: Date | null;
  /** Saldo saat ini (string 4 desimal). Negatif pada kartu kredit = tagihan. */
  balance: string;
};

const select = {
  id: true,
  name: true,
  type: true,
  currency: true,
  institution: true,
  isLiability: true,
  isLiquid: true,
  includeInNetWorth: true,
  color: true,
  icon: true,
  sortOrder: true,
  archivedAt: true,
} as const;

type AccountRow = Prisma.AccountGetPayload<{ select: typeof select }>;

function toView(row: AccountRow, balance: Money): AccountView {
  return { ...row, balance: toApiString(balance) };
}

/** Flag yang diturunkan dari type: liabilitas tidak pernah dihitung likuid (CHECK di DB). */
function derivedFlags(type: AccountTypeValue, isLiquid: boolean | undefined) {
  const isLiability = isLiabilityType(type);
  return {
    isLiability,
    isLiquid: isLiability ? false : (isLiquid ?? type !== "INVESTMENT"),
  };
}

export async function listAccounts(
  userId: string,
  opts: { includeArchived?: boolean } = {},
): Promise<AccountView[]> {
  const rows = await db.account.findMany({
    where: { userId, ...(opts.includeArchived ? {} : { archivedAt: null }) },
    select,
    orderBy: [{ archivedAt: { sort: "asc", nulls: "first" } }, { sortOrder: "asc" }, { name: "asc" }],
  });
  // Saldo "saat ini" = s.d. hari ini; transaksi bertanggal depan belum memengaruhi saldo,
  // sama dengan cara rekonsiliasi menghitung.
  const balances = await getAccountBalances(userId, { accountIds: rows.map((r) => r.id), asOf: today() });
  return rows.map((r) => toView(r, balanceOf(balances, r.id)));
}

export async function getAccount(userId: string, accountId: string): Promise<AccountView> {
  const row = await db.account.findFirst({ where: { id: accountId, userId }, select });
  if (!row) throw Errors.notFound("Akun");
  const balances = await getAccountBalances(userId, { accountIds: [row.id], asOf: today() });
  return toView(row, balanceOf(balances, row.id));
}

/** Pastikan akun milik user (dan aktif, bila diminta). Dipakai modul transaksi. */
export async function requireAccount(
  client: Prisma.TransactionClient | typeof db,
  userId: string,
  accountId: string,
  opts: { active?: boolean } = {},
) {
  const account = await client.account.findFirst({
    where: { id: accountId, userId },
    select: { id: true, name: true, currency: true, archivedAt: true, type: true },
  });
  if (!account) throw Errors.notFound("Akun");
  if (opts.active && account.archivedAt) {
    throw Errors.validation(`Akun "${account.name}" sudah diarsipkan. Aktifkan kembali untuk mencatat transaksi.`);
  }
  return account;
}

export async function createAccount(userId: string, input: CreateAccountInput): Promise<AccountView> {
  const flags = derivedFlags(input.type, input.isLiquid);
  const opening = input.openingBalance ?? ZERO;
  const openingDate: DateOnly = input.openingDate ?? today();

  const id = await db.$transaction(async (tx) => {
    const last = await tx.account.aggregate({ where: { userId }, _max: { sortOrder: true } });
    const account = await tx.account.create({
      data: {
        userId,
        name: input.name,
        type: input.type,
        currency: input.currency,
        institution: input.institution,
        includeInNetWorth: input.includeInNetWorth,
        color: input.color,
        icon: input.icon,
        sortOrder: (last._max.sortOrder ?? -1) + 1,
        ...flags,
      },
      select,
    });

    if (!opening.isZero()) {
      await tx.transaction.create({
        data: {
          userId,
          type: "ADJUSTMENT",
          transactionDate: toDbDate(openingDate),
          description: "Saldo awal",
          source: "SYSTEM",
          idempotencyKey: openingKey(account.id),
          entries: {
            create: {
              accountId: account.id,
              amount: opening.toFixed(4),
            },
          },
        },
      });
    }

    await writeAudit(tx, {
      userId,
      entityType: "account",
      entityId: account.id,
      action: "CREATE",
      after: { ...account, openingBalance: opening, openingDate },
    });
    return account.id;
  });

  return getAccount(userId, id);
}

export async function updateAccount(userId: string, accountId: string, input: UpdateAccountInput): Promise<AccountView> {
  await db.$transaction(async (tx) => {
    const before = await tx.account.findFirst({ where: { id: accountId, userId }, select });
    if (!before) throw Errors.notFound("Akun");

    if (input.currency && input.currency !== before.currency) {
      const used = await tx.transactionEntry.count({ where: { accountId, userId } });
      if (used > 0) {
        throw Errors.validation("Mata uang tidak bisa diubah karena akun sudah punya transaksi.");
      }
    }

    const type = input.type ?? before.type;
    const flags = derivedFlags(type, input.isLiquid ?? (input.type ? undefined : before.isLiquid));

    const after = await tx.account.update({
      where: { id: accountId },
      data: {
        name: input.name,
        type: input.type,
        currency: input.currency,
        institution: input.institution,
        includeInNetWorth: input.includeInNetWorth,
        color: input.color,
        icon: input.icon,
        sortOrder: input.sortOrder,
        ...flags,
      },
      select,
    });
    await writeAudit(tx, { userId, entityType: "account", entityId: accountId, action: "UPDATE", before, after });
  });
  return getAccount(userId, accountId);
}

export async function setAccountArchived(userId: string, accountId: string, archived: boolean): Promise<AccountView> {
  await db.$transaction(async (tx) => {
    const result = await tx.account.updateMany({
      where: { id: accountId, userId },
      data: { archivedAt: archived ? new Date() : null },
    });
    if (result.count === 0) throw Errors.notFound("Akun");
    await writeAudit(tx, {
      userId,
      entityType: "account",
      entityId: accountId,
      action: archived ? "DELETE" : "RESTORE",
      after: { archived },
    });
  });
  return getAccount(userId, accountId);
}

/**
 * Hapus permanen hanya bila akun belum dipakai: satu-satunya transaksinya adalah saldo awal
 * (yang ikut dihapus). Akun dengan riwayat harus diarsipkan agar laporan lama tetap benar.
 */
export async function deleteAccount(userId: string, accountId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const account = await tx.account.findFirst({ where: { id: accountId, userId }, select });
    if (!account) throw Errors.notFound("Akun");

    // Saldo awal = ADJUSTMENT buatan sistem dengan key opening:<id>. Ketiganya dicek agar transaksi
    // lain (mis. key tiruan dari klien) tidak dianggap saldo awal dan ikut terhapus.
    const opening = { idempotencyKey: openingKey(accountId), type: "ADJUSTMENT", source: "SYSTEM" } as const;
    const otherEntries = await tx.transactionEntry.count({
      where: { accountId, userId, NOT: { transaction: opening } },
    });
    const linked =
      (await tx.balanceCheck.count({ where: { accountId, userId } })) +
      (await tx.investment.count({ where: { accountId, userId } })) +
      (await tx.recurringTransaction.count({
        where: { userId, OR: [{ accountId }, { toAccountId: accountId }] },
      }));
    if (otherEntries + linked > 0) {
      throw Errors.conflict("Akun sudah punya riwayat transaksi. Arsipkan akun ini alih-alih menghapusnya.");
    }

    await tx.transaction.deleteMany({
      where: { userId, ...opening, entries: { every: { accountId } } },
    });
    await tx.account.delete({ where: { id: accountId } });
    await writeAudit(tx, { userId, entityType: "account", entityId: accountId, action: "DELETE", before: account });
  });
}

/** Ringkasan untuk halaman akun: total aset & liabilitas (mata uang dasar saja; FX di Tahap 6/8). */
export function summarizeAccounts(accounts: AccountView[], baseCurrency = "IDR") {
  let assets = ZERO;
  let liabilities = ZERO;
  for (const a of accounts) {
    if (a.archivedAt || !a.includeInNetWorth || a.currency !== baseCurrency) continue;
    const b = ZERO.plus(a.balance);
    if (b.gt(0)) assets = assets.plus(b);
    else liabilities = liabilities.plus(b.neg());
  }
  return {
    totalAssets: toApiString(assets),
    totalLiabilities: toApiString(liabilities),
    netWorth: toApiString(assets.minus(liabilities)),
  };
}
