import { afterAll, describe, expect, it } from "vitest";
import { createTransactionSchema } from "@/server/modules/transactions/transactions.schema";
import { quickTransactionSchema } from "@/server/modules/quick/quick.schema";
import { writeLedgerTransaction } from "@/server/modules/ledger/write";
import { money } from "@/lib/money";
import { deleteTransaction, restoreTransaction, updateTransaction } from "@/server/modules/transactions/transactions.service";
import { updateTransactionSchema } from "@/server/modules/transactions/transactions.schema";
import { catchError } from "../support/factories";
import { balance, catId, d, db, makeUser, mkAccount, mkTx, removeUsers } from "../support/finance";

const users: string[] = [];
afterAll(async () => {
  await removeUsers(users);
  await db.$disconnect();
});

async function world() {
  const userId = await makeUser("lw");
  users.push(userId);
  const bank = (await mkAccount(userId, "BCA", { opening: "5000000", openingDate: "2026-01-01" })).id;
  return { userId, bank };
}

/** Transaksi DEBT mentah (seperti yang akan ditulis modul utang): satu entry tanpa kategori. */
async function mkDebt(userId: string, accountId: string, key?: string) {
  return db.$transaction((tx) =>
    writeLedgerTransaction(tx, {
      userId,
      type: "DEBT",
      date: d("2026-03-01"),
      description: "Pencairan utang",
      source: "SYSTEM",
      idempotencyKey: key,
      entries: [{ accountId, categoryId: null, amount: money("1000000") }],
    }),
  );
}

describe("writeLedgerTransaction", () => {
  it("menulis entry bertanda dan memengaruhi saldo", async () => {
    const { userId, bank } = await world();
    await mkDebt(userId, bank);
    expect(await balance(userId, bank)).toBe("6000000.0000");
  });
});

describe("restoreTransaction untuk transaksi yang dikelola modul lain", () => {
  it("menolak memulihkan transaksi DEBT", async () => {
    const { userId, bank } = await world();
    const id = await mkDebt(userId, bank);
    await db.transaction.update({ where: { id }, data: { deletedAt: new Date() } });
    const err = await catchError(() => restoreTransaction(userId, id));
    expect(err).toMatchObject({ code: "CONFLICT" });
    expect(await balance(userId, bank)).toBe("5000000.0000");
  });

  it("menolak memulihkan transaksi ber-idempotencyKey debtpay:", async () => {
    const { userId, bank } = await world();
    const food = await catId(userId, "Makan di Luar", "Makanan & Minuman");
    const { transaction } = await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: food, amount: "10000", date: "2026-03-02" });
    await db.transaction.update({
      where: { id: transaction.id },
      data: { deletedAt: new Date(), idempotencyKey: "debtpay:00000000-0000-4000-8000-000000000001" },
    });
    expect(await catchError(() => restoreTransaction(userId, transaction.id))).toMatchObject({ code: "CONFLICT" });
  });

  it("transaksi biasa tetap bisa dihapus dan dipulihkan", async () => {
    const { userId, bank } = await world();
    const food = await catId(userId, "Makan di Luar", "Makanan & Minuman");
    const { transaction } = await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: food, amount: "10000", date: "2026-03-02" });
    await deleteTransaction(userId, transaction.id);
    await restoreTransaction(userId, transaction.id);
    expect(await balance(userId, bank)).toBe("4990000.0000");
  });
});

describe("transaksi hasil kontribusi tujuan tabungan", () => {
  it("tidak bisa diubah atau dihapus dari API transaksi umum", async () => {
    const { userId, bank } = await world();
    const food = await catId(userId, "Makan di Luar", "Makanan & Minuman");
    const { transaction } = await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: food, amount: "10000", date: "2026-03-02" });
    const goal = await db.savingsGoal.create({ data: { userId, name: "Liburan", targetAmount: "1000000" } });
    await db.savingsContribution.create({
      data: { goalId: goal.id, userId, amount: "10000", contributionDate: new Date("2026-03-02"), transactionId: transaction.id },
    });
    const input = updateTransactionSchema.parse({ type: "EXPENSE", accountId: bank, categoryId: food, amount: "20000", date: "2026-03-02" });
    expect(await catchError(() => updateTransaction(userId, transaction.id, input))).toMatchObject({ code: "CONFLICT" });
    expect(await catchError(() => deleteTransaction(userId, transaction.id))).toMatchObject({ code: "CONFLICT" });
  });
});

describe("awalan idempotencyKey yang dicadangkan", () => {
  it.each(["opening", "seed", "debtpay", "recurring", "goal"])("menolak awalan %s:", (prefix) => {
    const raw = { type: "EXPENSE", accountId: "00000000-0000-4000-8000-000000000001", categoryId: "00000000-0000-4000-8000-000000000002", amount: "1000", date: "2026-03-02" };
    expect(createTransactionSchema.safeParse({ ...raw, idempotencyKey: `${prefix}:abcdefgh` }).success).toBe(false);
    expect(quickTransactionSchema.safeParse({ account: "BCA", category: "Makan", amount: "1000", idempotencyKey: `${prefix}:abcdefgh` }).success).toBe(false);
    expect(createTransactionSchema.safeParse({ ...raw, idempotencyKey: "klien-abcdefgh" }).success).toBe(true);
  });
});
