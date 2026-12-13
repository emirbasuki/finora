import "server-only";
import { today, type DateOnly } from "@/lib/dates";
import { formatMoney, toApiString, type Money } from "@/lib/money";
import { db } from "@/server/db";
import { Errors } from "@/server/lib/errors";
import { DEFAULT_SYSTEM_KEYS } from "@/server/modules/categories/default-categories";
import { getAccountBalance, getAccountBalances, balanceOf } from "@/server/modules/ledger/balances";
import { createBalanceCheck } from "@/server/modules/reconciliation/reconciliation.service";
import { createTransaction } from "@/server/modules/transactions/transactions.service";
import type { QuickTransactionInput } from "./quick.schema";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLocaleLowerCase("id-ID");
/** Pemisah induk/sub untuk label kategori di Shortcut. */
const SEP = " / ";

async function userToday(userId: string): Promise<DateOnly> {
  const profile = await db.userProfile.findUnique({ where: { userId }, select: { timezone: true } });
  return today(profile?.timezone ?? undefined);
}

async function resolveAccount(userId: string, ref: string) {
  const accounts = await db.account.findMany({
    where: { userId, archivedAt: null },
    select: { id: true, name: true, currency: true },
  });
  const match = UUID_RE.test(ref)
    ? accounts.find((a) => a.id === ref.toLowerCase())
    : accounts.find((a) => norm(a.name) === norm(ref));
  if (!match) {
    throw Errors.validation(`Akun "${ref}" tidak ditemukan.`, { available: accounts.map((a) => a.name) });
  }
  return match;
}

async function resolveCategory(userId: string, kind: "INCOME" | "EXPENSE", ref: string | undefined) {
  if (!ref) {
    const key = kind === "EXPENSE" ? DEFAULT_SYSTEM_KEYS.OTHER_EXPENSE : DEFAULT_SYSTEM_KEYS.OTHER_INCOME;
    const fallback = await db.category.findUnique({ where: { userId_systemKey: { userId, systemKey: key } } });
    if (!fallback) throw Errors.validation("Kategori wajib diisi.");
    return fallback;
  }
  const categories = await db.category.findMany({
    where: { userId, kind, archivedAt: null },
    select: { id: true, name: true, parent: { select: { name: true } } },
  });
  if (UUID_RE.test(ref)) {
    const byId = categories.find((c) => c.id === ref.toLowerCase());
    if (byId) return byId;
  }
  const label = (c: (typeof categories)[number]) => (c.parent ? `${c.parent.name}${SEP}${c.name}` : c.name);
  const wanted = norm(ref);
  const exact = categories.filter((c) => norm(label(c)) === wanted);
  const byName = exact.length > 0 ? exact : categories.filter((c) => norm(c.name) === wanted);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    throw Errors.validation(`Kategori "${ref}" ada di beberapa induk. Tulis lengkap, mis. "${label(byName[0]!)}".`, {
      candidates: byName.map(label),
    });
  }
  throw Errors.validation(`Kategori "${ref}" tidak ditemukan.`, { available: categories.map(label) });
}

/** Catat pemasukan/pengeluaran dari iOS Shortcut. Mengembalikan pesan singkat untuk notifikasi. */
export async function quickCapture(userId: string, input: QuickTransactionInput) {
  const account = await resolveAccount(userId, input.account);
  const category = await resolveCategory(userId, input.type, input.category);
  const date = input.date ?? (await userToday(userId));

  const result = await createTransaction(
    userId,
    {
      type: input.type,
      accountId: account.id,
      categoryId: category.id,
      amount: input.amount,
      isRefund: false,
      date,
      description: input.description,
      notes: null,
      idempotencyKey: input.idempotencyKey,
    },
    { source: "SHORTCUT" },
  );

  const balance = await getAccountBalance(userId, account.id);
  const fmt = (v: string | { toString(): string }) => formatMoney(v.toString(), { currency: account.currency });
  const verb = input.type === "EXPENSE" ? "dari" : "ke";
  let message = `${result.replayed ? "Sudah tercatat" : "Tercatat"}: ${result.transaction.description} ${fmt(
    result.transaction.amount,
  )} ${verb} ${account.name}. Saldo ${account.name}: ${fmt(balance)}.`;
  if (result.possibleDuplicates.length > 0) {
    message += " ⚠️ Ada transaksi mirip di tanggal berdekatan, cek apakah dobel.";
  }

  return {
    message,
    replayed: result.replayed,
    transaction: result.transaction,
    accountBalance: toApiString(balance),
    possibleDuplicates: result.possibleDuplicates,
  };
}

/** Data untuk menu "Choose from List" di Shortcut. */
export async function quickOptions(userId: string) {
  const [accounts, categories] = await Promise.all([
    db.account.findMany({
      where: { userId, archivedAt: null },
      select: { id: true, name: true, currency: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
    db.category.findMany({
      where: { userId, archivedAt: null },
      select: { name: true, kind: true, parentId: true, parent: { select: { name: true } }, sortOrder: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
  ]);
  const balances = await getAccountBalances(userId, { accountIds: accounts.map((a) => a.id) });
  const label = (c: (typeof categories)[number]) => (c.parent ? `${c.parent.name}${SEP}${c.name}` : c.name);
  const labels = (kind: "INCOME" | "EXPENSE") =>
    categories
      .filter((c) => c.kind === kind)
      .map(label)
      .sort((a, b) => a.localeCompare(b, "id"));

  return {
    accounts: accounts.map((a) => a.name),
    accountDetails: accounts.map((a) => ({ ...a, balance: toApiString(balanceOf(balances, a.id)) })),
    expenseCategories: labels("EXPENSE"),
    incomeCategories: labels("INCOME"),
  };
}

export async function quickBalanceCheck(
  userId: string,
  input: { account: string; balance: Money; adjust: boolean },
) {
  const account = await resolveAccount(userId, input.account);
  const check = await createBalanceCheck(userId, {
    accountId: account.id,
    checkedDate: await userToday(userId),
    actualBalance: input.balance,
    adjust: input.adjust,
    notes: null,
  });
  const fmt = (v: string) => formatMoney(v, { currency: account.currency });
  const message =
    check.status === "MATCHED"
      ? `✅ ${account.name} cocok: ${fmt(check.actualBalance)}.`
      : check.status === "ADJUSTED"
        ? `Selisih ${fmt(check.difference)} di ${account.name} dicatat sebagai penyesuaian. Saldo sekarang ${fmt(check.actualBalance)}.`
        : `⚠️ ${account.name} selisih ${fmt(check.difference)} (Finora ${fmt(check.computedBalance)}, bank ${fmt(check.actualBalance)}). Cek transaksi yang terlewat.`;
  return { message, check };
}
