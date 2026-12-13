import { afterAll, describe, expect, it } from "vitest";
import { createBalanceCheck } from "@/server/modules/reconciliation/reconciliation.service";
import { setAccountArchived } from "@/server/modules/accounts/accounts.service";
import { setCategoryArchived } from "@/server/modules/categories/categories.service";
import { createAccountSchema } from "@/server/modules/accounts/accounts.schema";
import { createAccount } from "@/server/modules/accounts/accounts.service";
import { createBalanceCheckSchema } from "@/server/modules/reconciliation/reconciliation.schema";
import {
  listTransactionsQuery,
  updateTransactionSchema,
} from "@/server/modules/transactions/transactions.schema";
import {
  deleteTransaction,
  getTransaction,
  listTransactions,
  restoreTransaction,
  updateTransaction,
} from "@/server/modules/transactions/transactions.service";
import { toAppError } from "@/server/lib/errors";
import { createTransaction } from "@/server/modules/transactions/transactions.service";
import { createTransactionSchema } from "@/server/modules/transactions/transactions.schema";
import { catchError, createLedgerTransaction } from "../support/factories";
import { balance, catId, db, makeUser, mkAccount, mkTx, removeUsers, sysCatId } from "../support/finance";

const users: string[] = [];
afterAll(async () => {
  await removeUsers(users);
  await db.$disconnect();
});

async function world() {
  const userId = await makeUser("svc");
  users.push(userId);
  const bank = (await mkAccount(userId, "BCA")).id;
  const wallet = (await mkAccount(userId, "GoPay", { type: "EWALLET" })).id;
  const food = await catId(userId, "Makan di Luar", "Makanan & Minuman");
  const salary = await catId(userId, "Gaji");
  return { userId, bank, wallet, food, salary };
}
type World = Awaited<ReturnType<typeof world>>;

const expense = (w: World, amount: string, date: string, extra: Record<string, unknown> = {}) => ({
  type: "EXPENSE",
  accountId: w.bank,
  categoryId: w.food,
  amount,
  date,
  ...extra,
});
const income = (w: World, amount: string, date: string, extra: Record<string, unknown> = {}) => ({
  type: "INCOME",
  accountId: w.bank,
  categoryId: w.salary,
  amount,
  date,
  ...extra,
});
const transfer = (w: World, amount: string, date: string, extra: Record<string, unknown> = {}) => ({
  type: "TRANSFER",
  fromAccountId: w.bank,
  toAccountId: w.wallet,
  amount,
  date,
  ...extra,
});

const counts = async (userId: string) => ({
  tx: await db.transaction.count({ where: { userId } }),
  entries: await db.transactionEntry.count({ where: { userId } }),
});

// ---------------------------------------------------------------------------
describe("saldo", () => {
  it("saldo awal dicatat sebagai ADJUSTMENT sistem dengan idempotencyKey opening:<id>", async () => {
    const userId = await makeUser("open");
    users.push(userId);
    const acc = await mkAccount(userId, "Tabungan", { opening: "1000000", openingDate: "2026-01-01" });
    expect(acc.balance).toBe("1000000.0000");
    const row = await db.transaction.findFirstOrThrow({ where: { userId, idempotencyKey: `opening:${acc.id}` } });
    expect(row.type).toBe("ADJUSTMENT");
    expect(row.source).toBe("SYSTEM");
    expect(await balance(userId, acc.id, "2025-12-31")).toBe("0.0000");
  });

  it("tanpa saldo awal tidak ada transaksi dan saldo 0", async () => {
    const w = await world();
    expect(await db.transaction.count({ where: { userId: w.userId } })).toBe(0);
    expect(await balance(w.userId, w.bank)).toBe("0.0000");
  });

  it("income menambah, expense mengurangi, refund membalik tanda", async () => {
    const w = await world();
    await mkTx(w.userId, income(w, "5000000", "2026-02-01"));
    await mkTx(w.userId, expense(w, "150000", "2026-02-02"));
    expect(await balance(w.userId, w.bank)).toBe("4850000.0000");

    const refundExpense = await mkTx(w.userId, expense(w, "30000", "2026-02-03", { isRefund: true }));
    expect(refundExpense.transaction.isRefund).toBe(true);
    expect(refundExpense.transaction.entries[0]!.amount).toBe("30000.0000");
    expect(await balance(w.userId, w.bank)).toBe("4880000.0000");

    const refundIncome = await mkTx(w.userId, income(w, "100000", "2026-02-04", { isRefund: true }));
    expect(refundIncome.transaction.isRefund).toBe(true);
    expect(refundIncome.transaction.entries[0]!.amount).toBe("-100000.0000");
    expect(await balance(w.userId, w.bank)).toBe("4780000.0000");
  });

  it("transfer: jumlah saldo semua akun tidak berubah (zero-sum)", async () => {
    const w = await world();
    await mkTx(w.userId, income(w, "1000000", "2026-02-01"));
    const before = Number(await balance(w.userId, w.bank)) + Number(await balance(w.userId, w.wallet));
    await mkTx(w.userId, transfer(w, "400000", "2026-02-02"));
    expect(await balance(w.userId, w.bank)).toBe("600000.0000");
    expect(await balance(w.userId, w.wallet)).toBe("400000.0000");
    expect(Number(await balance(w.userId, w.bank)) + Number(await balance(w.userId, w.wallet))).toBe(before);
  });

  it("biaya transfer hanya mengurangi akun asal, tercatat sebagai EXPENSE anak di kategori BANK_FEE", async () => {
    const w = await world();
    const res = await mkTx(w.userId, transfer(w, "400000", "2026-02-02", { fee: "2500" }));
    expect(await balance(w.userId, w.bank)).toBe("-402500.0000");
    expect(await balance(w.userId, w.wallet)).toBe("400000.0000");
    expect(res.transaction.children).toHaveLength(1);
    const child = await db.transaction.findFirstOrThrow({
      where: { parentId: res.transaction.id },
      include: { entries: true },
    });
    expect(child.type).toBe("EXPENSE");
    expect(child.entries).toHaveLength(1);
    expect(child.entries[0]!.accountId).toBe(w.bank);
    expect(child.entries[0]!.categoryId).toBe(await sysCatId(w.userId, "BANK_FEE"));
    expect(child.entries[0]!.amount.toFixed(4)).toBe("-2500.0000");
  });

  it("fee 0 tidak membuat transaksi anak", async () => {
    const w = await world();
    const res = await mkTx(w.userId, transfer(w, "1000", "2026-02-02", { fee: "0" }));
    expect(res.transaction.children).toHaveLength(0);
    expect(await db.transaction.count({ where: { userId: w.userId } })).toBe(1);
  });

  it("feeCategoryId kustom dipakai untuk biaya", async () => {
    const w = await world();
    const cat = await catId(w.userId, "Hiburan");
    const res = await mkTx(w.userId, transfer(w, "1000", "2026-02-02", { fee: "100", feeCategoryId: cat }));
    expect(res.transaction.children[0]!.categoryName).toBe("Hiburan");
  });

  it("kartu kredit: saldo negatif = tagihan, dilunasi dengan transfer", async () => {
    const userId = await makeUser("cc");
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "5000000", openingDate: "2026-01-01" })).id;
    const card = await mkAccount(userId, "Visa", { type: "CREDIT_CARD", opening: "-1000000", openingDate: "2026-01-01" });
    expect(card.isLiability).toBe(true);
    expect(card.isLiquid).toBe(false);
    expect(card.balance).toBe("-1000000.0000");
    const food = await catId(userId, "Makan di Luar", "Makanan & Minuman");
    await mkTx(userId, { type: "EXPENSE", accountId: card.id, categoryId: food, amount: "250000", date: "2026-01-05" });
    expect(await balance(userId, card.id)).toBe("-1250000.0000");
    await mkTx(userId, { type: "TRANSFER", fromAccountId: bank, toAccountId: card.id, amount: "1250000", date: "2026-01-06" });
    expect(await balance(userId, card.id)).toBe("0.0000");
    expect(await balance(userId, bank)).toBe("3750000.0000");
  });

  it("asOf bersifat inklusif", async () => {
    const w = await world();
    await mkTx(w.userId, income(w, "100", "2026-01-10"));
    await mkTx(w.userId, income(w, "200", "2026-01-15"));
    await mkTx(w.userId, income(w, "400", "2026-01-20"));
    expect(await balance(w.userId, w.bank, "2026-01-09")).toBe("0.0000");
    expect(await balance(w.userId, w.bank, "2026-01-10")).toBe("100.0000");
    expect(await balance(w.userId, w.bank, "2026-01-15")).toBe("300.0000");
    expect(await balance(w.userId, w.bank, "2026-01-19")).toBe("300.0000");
    expect(await balance(w.userId, w.bank, "2026-01-20")).toBe("700.0000");
    expect(await balance(w.userId, w.bank)).toBe("700.0000");
  });

  it("transaksi terhapus tidak dihitung, dan kembali setelah restore", async () => {
    const w = await world();
    const a = await mkTx(w.userId, income(w, "1000", "2026-01-10"));
    await mkTx(w.userId, expense(w, "300", "2026-01-11"));
    expect(await balance(w.userId, w.bank)).toBe("700.0000");
    await deleteTransaction(w.userId, a.transaction.id);
    expect(await balance(w.userId, w.bank)).toBe("-300.0000");
    await restoreTransaction(w.userId, a.transaction.id);
    expect(await balance(w.userId, w.bank)).toBe("700.0000");
  });
});

// ---------------------------------------------------------------------------
describe("metrik pemasukan/pengeluaran (totals)", () => {
  it("transfer & penyesuaian tidak masuk; refund mengurangi; biaya dihitung sebagai pengeluaran", async () => {
    const w = await world();
    await mkTx(w.userId, income(w, "1000000", "2026-03-01"));
    await mkTx(w.userId, expense(w, "100000", "2026-03-02"));
    await mkTx(w.userId, expense(w, "30000", "2026-03-03", { isRefund: true }));
    await mkTx(w.userId, transfer(w, "500000", "2026-03-04", { fee: "2500" }));
    await mkTx(w.userId, { type: "ADJUSTMENT", accountId: w.bank, amount: "-9999", date: "2026-03-05" });
    const list = await listTransactions(w.userId, listTransactionsQuery.parse({}));
    expect(list.totals).toEqual({ income: "1000000.0000", expense: "72500.0000" });
    // 5 transaksi + 1 biaya anak
    expect(list.total).toBe(6);
  });

  it("refund pemasukan mengurangi total income", async () => {
    const w = await world();
    await mkTx(w.userId, income(w, "1000", "2026-03-01"));
    await mkTx(w.userId, income(w, "400", "2026-03-02", { isRefund: true }));
    const list = await listTransactions(w.userId, listTransactionsQuery.parse({}));
    expect(list.totals.income).toBe("600.0000");
    expect(list.totals.expense).toBe("0.0000");
  });

  it("saldo awal (ADJUSTMENT) tidak dianggap pemasukan", async () => {
    const userId = await makeUser("open2");
    users.push(userId);
    await mkAccount(userId, "Tabungan", { opening: "5000000", openingDate: "2026-01-01" });
    const list = await listTransactions(userId, listTransactionsQuery.parse({}));
    expect(list.totals).toEqual({ income: "0.0000", expense: "0.0000" });
    expect(list.total).toBe(1);
  });
});

// ---------------------------------------------------------------------------
describe("atomisitas & validasi pembuatan", () => {
  async function expectNothingWritten(w: World, fn: () => Promise<unknown>, status: number) {
    const before = await counts(w.userId);
    const err = await catchError(fn);
    expect(err).toMatchObject({ status });
    expect(await counts(w.userId)).toEqual(before);
    expect(await db.transaction.count({ where: { userId: w.userId, deletedAt: { not: null } } })).toBe(0);
  }

  it("transfer ke akun milik user lain: 404, tidak ada baris tersisa", async () => {
    const w = await world();
    const other = await world();
    await expectNothingWritten(w, () => mkTx(w.userId, transfer(w, "1000", "2026-02-01", { toAccountId: other.bank })), 404);
    await expectNothingWritten(w, () => mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fromAccountId: other.bank })), 404);
    expect(await counts(other.userId)).toEqual({ tx: 0, entries: 0 });
  });

  it("transfer ke akun yang sama lolos validasi service tetapi ditolak trigger ledger (422), tanpa baris tersisa", async () => {
    const w = await world();
    const parsed = createTransactionSchema.parse(transfer(w, "1000", "2026-02-01"));
    (parsed as { toAccountId: string }).toAccountId = w.bank;
    const before = await counts(w.userId);
    const err = await catchError(() => createTransaction(w.userId, parsed));
    expect(toAppError(err)).toMatchObject({ status: 422, code: "LEDGER_VIOLATION" });
    expect(await counts(w.userId)).toEqual(before);
  });

  it("transfer beda mata uang: 422, tidak ada baris tersisa (termasuk biaya)", async () => {
    const w = await world();
    const usd = (await mkAccount(w.userId, "Wise USD", { currency: "USD" })).id;
    await expectNothingWritten(
      w,
      () => mkTx(w.userId, transfer(w, "1000", "2026-02-01", { toAccountId: usd, fee: "100" })),
      422,
    );
  });

  it("transfer dari/ke akun yang diarsipkan: 422, tidak ada baris tersisa", async () => {
    const w = await world();
    await setAccountArchived(w.userId, w.wallet, true);
    await expectNothingWritten(w, () => mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fee: "100" })), 422);
    await expectNothingWritten(
      w,
      () => mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fromAccountId: w.wallet, toAccountId: w.bank })),
      422,
    );
  });

  it("transfer dengan kategori biaya salah jenis: 422 dan transfer-nya tidak ikut tersimpan", async () => {
    const w = await world();
    await expectNothingWritten(w, () => mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fee: "100", feeCategoryId: w.salary })), 422);
  });

  it("transfer dengan kategori biaya milik user lain: 404", async () => {
    const w = await world();
    const other = await world();
    await expectNothingWritten(
      w,
      () => mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fee: "100", feeCategoryId: other.food })),
      404,
    );
  });

  it("income/expense: akun/kategori user lain 404, kategori salah jenis 422, akun/kategori diarsipkan 422", async () => {
    const w = await world();
    const other = await world();
    await expectNothingWritten(w, () => mkTx(w.userId, expense(w, "1000", "2026-02-01", { accountId: other.bank })), 404);
    await expectNothingWritten(w, () => mkTx(w.userId, expense(w, "1000", "2026-02-01", { categoryId: other.food })), 404);
    await expectNothingWritten(w, () => mkTx(w.userId, expense(w, "1000", "2026-02-01", { categoryId: w.salary })), 422);
    await expectNothingWritten(w, () => mkTx(w.userId, income(w, "1000", "2026-02-01", { categoryId: w.food })), 422);
    await setCategoryArchived(w.userId, w.food, true);
    await expectNothingWritten(w, () => mkTx(w.userId, expense(w, "1000", "2026-02-01")), 422);
    await setAccountArchived(w.userId, w.bank, true);
    await expectNothingWritten(w, () => mkTx(w.userId, income(w, "1000", "2026-02-01")), 422);
  });

  it("penyesuaian ke akun user lain: 404", async () => {
    const w = await world();
    const other = await world();
    await expectNothingWritten(
      w,
      () => mkTx(w.userId, { type: "ADJUSTMENT", accountId: other.bank, amount: "10", date: "2026-02-01" }),
      404,
    );
  });

  it("deskripsi default mengikuti kategori / jenis transaksi", async () => {
    const w = await world();
    const e = await mkTx(w.userId, expense(w, "1000", "2026-02-01"));
    expect(e.transaction.description).toBe("Makan di Luar");
    const r = await mkTx(w.userId, expense(w, "1000", "2026-02-01", { isRefund: true }));
    expect(r.transaction.description).toBe("Refund Makan di Luar");
    const t = await mkTx(w.userId, transfer(w, "1000", "2026-02-01"));
    expect(t.transaction.description).toBe("Transfer BCA → GoPay");
    const a = await mkTx(w.userId, { type: "ADJUSTMENT", accountId: w.bank, amount: "5", date: "2026-02-01" });
    expect(a.transaction.description).toBe("Penyesuaian saldo");
  });

  it("menulis audit log CREATE", async () => {
    const w = await world();
    const res = await mkTx(w.userId, expense(w, "1000", "2026-02-01"));
    const audit = await db.auditLog.findMany({ where: { userId: w.userId, entityId: res.transaction.id } });
    expect(audit.map((a) => a.action)).toEqual(["CREATE"]);
    expect(audit[0]!.entityType).toBe("transaction");
  });

  it("source SHORTCUT diteruskan ke header dan biaya anak", async () => {
    const w = await world();
    const res = await mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fee: "100" }), { source: "SHORTCUT" });
    expect(res.transaction.source).toBe("SHORTCUT");
    const child = await db.transaction.findFirstOrThrow({ where: { parentId: res.transaction.id } });
    expect(child.source).toBe("SHORTCUT");
  });
});

// ---------------------------------------------------------------------------
describe("idempotensi", () => {
  it("key sama mengembalikan transaksi yang sama (replayed: true)", async () => {
    const w = await world();
    const key = "idem-key-0001";
    const first = await mkTx(w.userId, expense(w, "1000", "2026-02-01", { idempotencyKey: key }));
    const second = await mkTx(w.userId, expense(w, "1000", "2026-02-01", { idempotencyKey: key }));
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.transaction.id).toBe(first.transaction.id);
    expect(await db.transaction.count({ where: { userId: w.userId } })).toBe(1);
    expect(await balance(w.userId, w.bank)).toBe("-1000.0000");
  });

  it("key sama dengan payload berbeda tetap mengembalikan transaksi lama", async () => {
    const w = await world();
    const key = "idem-key-0002";
    const first = await mkTx(w.userId, expense(w, "1000", "2026-02-01", { idempotencyKey: key }));
    const second = await mkTx(w.userId, expense(w, "999999", "2026-03-01", { idempotencyKey: key }));
    expect(second.replayed).toBe(true);
    expect(second.transaction.id).toBe(first.transaction.id);
    expect(second.transaction.amount).toBe("1000.0000");
  });

  it("dua panggilan bersamaan dengan key sama menghasilkan tepat satu baris", async () => {
    const w = await world();
    const key = "idem-race-0001";
    const results = await Promise.all(
      Array.from({ length: 2 }, () => mkTx(w.userId, expense(w, "5000", "2026-02-01", { idempotencyKey: key }))),
    );
    expect(new Set(results.map((r) => r.transaction.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await db.transaction.count({ where: { userId: w.userId, idempotencyKey: key } })).toBe(1);
    expect(await balance(w.userId, w.bank)).toBe("-5000.0000");
  });

  it("lima panggilan bersamaan (transfer + biaya) tetap satu transaksi dan satu biaya", async () => {
    const w = await world();
    const key = "idem-race-0002";
    const results = await Promise.all(
      Array.from({ length: 5 }, () => mkTx(w.userId, transfer(w, "5000", "2026-02-01", { fee: "100", idempotencyKey: key }))),
    );
    expect(new Set(results.map((r) => r.transaction.id)).size).toBe(1);
    expect(await db.transaction.count({ where: { userId: w.userId } })).toBe(2); // induk + 1 biaya
    expect(await balance(w.userId, w.bank)).toBe("-5100.0000");
  });

  it("key yang sama dipakai dua user berbeda tidak saling bentrok", async () => {
    const a = await world();
    const b = await world();
    const key = "idem-shared-01";
    const ra = await mkTx(a.userId, expense(a, "1000", "2026-02-01", { idempotencyKey: key }));
    const rb = await mkTx(b.userId, expense(b, "1000", "2026-02-01", { idempotencyKey: key }));
    expect(ra.replayed).toBe(false);
    expect(rb.replayed).toBe(false);
    expect(ra.transaction.id).not.toBe(rb.transaction.id);
  });

  it("replay tidak menghasilkan possibleDuplicates dan tidak menulis audit baru", async () => {
    const w = await world();
    const key = "idem-key-0003";
    const first = await mkTx(w.userId, expense(w, "1000", "2026-02-01", { idempotencyKey: key }));
    const again = await mkTx(w.userId, expense(w, "1000", "2026-02-01", { idempotencyKey: key }));
    expect(again.possibleDuplicates).toEqual([]);
    expect(await db.auditLog.count({ where: { userId: w.userId, entityId: first.transaction.id } })).toBe(1);
  });

  it("[perilaku] key milik transaksi yang sudah dihapus tetap di-replay (mengembalikan transaksi terhapus)", async () => {
    const w = await world();
    const key = "idem-key-0004";
    const first = await mkTx(w.userId, expense(w, "1000", "2026-02-01", { idempotencyKey: key }));
    await deleteTransaction(w.userId, first.transaction.id);
    const again = await mkTx(w.userId, expense(w, "1000", "2026-02-01", { idempotencyKey: key }));
    // Didokumentasikan: Shortcut yang me-retry setelah user menghapus tidak membuat transaksi baru.
    expect(again.replayed).toBe(true);
    expect(again.transaction.deletedAt).not.toBeNull();
    expect(await balance(w.userId, w.bank)).toBe("0.0000");
  });
});

describe("possibleDuplicates", () => {
  it("peringatan untuk akun & nominal sama pada ±1 hari saja", async () => {
    const w = await world();
    await mkTx(w.userId, expense(w, "50000", "2026-04-10"));
    const same = await mkTx(w.userId, expense(w, "50000", "2026-04-10"));
    expect(same.possibleDuplicates).toHaveLength(1);
    const nextDay = await mkTx(w.userId, expense(w, "50000", "2026-04-11"));
    expect(nextDay.possibleDuplicates.length).toBeGreaterThanOrEqual(1);
    const farther = await mkTx(w.userId, expense(w, "50000", "2026-04-13"));
    expect(farther.possibleDuplicates).toHaveLength(0);
  });

  it("nominal berbeda, akun berbeda, atau tipe berbeda tidak dianggap duplikat", async () => {
    const w = await world();
    await mkTx(w.userId, expense(w, "50000", "2026-04-10"));
    expect((await mkTx(w.userId, expense(w, "50001", "2026-04-10"))).possibleDuplicates).toHaveLength(0);
    expect((await mkTx(w.userId, expense(w, "50000", "2026-04-10", { accountId: w.wallet }))).possibleDuplicates).toHaveLength(0);
    expect((await mkTx(w.userId, income(w, "50000", "2026-04-10"))).possibleDuplicates).toHaveLength(0);
  });

  it("transaksi terhapus tidak dihitung sebagai duplikat", async () => {
    const w = await world();
    const a = await mkTx(w.userId, expense(w, "50000", "2026-04-10"));
    await deleteTransaction(w.userId, a.transaction.id);
    expect((await mkTx(w.userId, expense(w, "50000", "2026-04-10"))).possibleDuplicates).toHaveLength(0);
  });

  it("transaksi user lain tidak dihitung", async () => {
    const a = await world();
    const b = await world();
    await mkTx(a.userId, expense(a, "50000", "2026-04-10"));
    expect((await mkTx(b.userId, expense(b, "50000", "2026-04-10"))).possibleDuplicates).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
describe("STALE pada cek saldo", () => {
  async function checkedWorld(checkDate: string) {
    const w = await world();
    await mkTx(w.userId, income(w, "1000", "2026-01-01"));
    const check = await createBalanceCheck(
      w.userId,
      createBalanceCheckSchema.parse({ accountId: w.bank, checkedDate: checkDate, actualBalance: "1000" }),
    );
    expect(check.status).toBe("MATCHED");
    return { w, checkId: check.id };
  }
  const status = async (id: string) => (await db.balanceCheck.findUniqueOrThrow({ where: { id } })).status;

  it("transaksi baru pada/sebelum tanggal cek menandai STALE; setelahnya tidak", async () => {
    const { w, checkId } = await checkedWorld("2026-01-15");
    await mkTx(w.userId, expense(w, "10", "2026-01-16"));
    expect(await status(checkId)).toBe("MATCHED");
    await mkTx(w.userId, expense(w, "10", "2026-01-15")); // tepat di tanggal cek
    expect(await status(checkId)).toBe("STALE");
  });

  it("transaksi di akun lain tidak mempengaruhi cek", async () => {
    const { w, checkId } = await checkedWorld("2026-01-15");
    await mkTx(w.userId, expense(w, "10", "2026-01-10", { accountId: w.wallet }));
    expect(await status(checkId)).toBe("MATCHED");
  });

  it("transfer ke akun yang dicek menandai STALE", async () => {
    const { w, checkId } = await checkedWorld("2026-01-15");
    await mkTx(w.userId, transfer(w, "10", "2026-01-10", { fromAccountId: w.wallet, toAccountId: w.bank }));
    expect(await status(checkId)).toBe("STALE");
  });

  it("update yang memindahkan tanggal melewati tanggal cek menandai STALE (tanggal lama maupun baru)", async () => {
    const { w, checkId } = await checkedWorld("2026-01-15");
    // tx di 20 Jan (setelah cek) lalu dipindah ke 05 Jan (sebelum cek): tanggal baru yang memicu
    const later = await mkTx(w.userId, expense(w, "10", "2026-01-20"));
    expect(await status(checkId)).toBe("MATCHED");
    await updateTransaction(w.userId, later.transaction.id, updateTransactionSchema.parse(expense(w, "10", "2026-01-05")));
    expect(await status(checkId)).toBe("STALE");
  });

  it("update yang memindahkan tanggal dari sebelum cek ke sesudahnya juga STALE (tanggal lama yang memicu)", async () => {
    const w = await world();
    const early = await mkTx(w.userId, expense(w, "10", "2026-01-05"));
    const check = await createBalanceCheck(
      w.userId,
      createBalanceCheckSchema.parse({ accountId: w.bank, checkedDate: "2026-01-15", actualBalance: "-10" }),
    );
    expect(check.status).toBe("MATCHED");
    await updateTransaction(w.userId, early.transaction.id, updateTransactionSchema.parse(expense(w, "10", "2026-01-20")));
    expect(await status(check.id)).toBe("STALE");
  });

  it("update akun: cek di akun lama dan akun baru sama-sama STALE", async () => {
    const w = await world();
    const t = await mkTx(w.userId, expense(w, "10", "2026-01-05"));
    const c1 = await createBalanceCheck(w.userId, createBalanceCheckSchema.parse({ accountId: w.bank, checkedDate: "2026-01-15", actualBalance: "-10" }));
    const c2 = await createBalanceCheck(w.userId, createBalanceCheckSchema.parse({ accountId: w.wallet, checkedDate: "2026-01-15", actualBalance: "0" }));
    await updateTransaction(w.userId, t.transaction.id, updateTransactionSchema.parse(expense(w, "10", "2026-01-05", { accountId: w.wallet })));
    expect(await status(c1.id)).toBe("STALE");
    expect(await status(c2.id)).toBe("STALE");
  });

  it("hapus dan restore menandai STALE", async () => {
    const w = await world();
    const t = await mkTx(w.userId, expense(w, "10", "2026-01-05"));
    const check = await createBalanceCheck(w.userId, createBalanceCheckSchema.parse({ accountId: w.bank, checkedDate: "2026-01-15", actualBalance: "-10" }));
    await deleteTransaction(w.userId, t.transaction.id);
    expect(await status(check.id)).toBe("STALE");
    // cek baru setelah penghapusan, lalu restore
    const check2 = await createBalanceCheck(w.userId, createBalanceCheckSchema.parse({ accountId: w.bank, checkedDate: "2026-01-16", actualBalance: "0" }));
    expect(check2.status).toBe("MATCHED");
    await restoreTransaction(w.userId, t.transaction.id);
    expect(await status(check2.id)).toBe("STALE");
  });
});

// ---------------------------------------------------------------------------
describe("update transaksi", () => {
  const put = (w: World, id: string, raw: Record<string, unknown>) =>
    updateTransaction(w.userId, id, updateTransactionSchema.parse(raw));

  it("mengubah nominal, tanggal, akun, kategori, deskripsi, catatan", async () => {
    const w = await world();
    const t = await mkTx(w.userId, expense(w, "1000", "2026-02-01"));
    const other = await catId(w.userId, "Belanja");
    const updated = await put(w, t.transaction.id, {
      type: "EXPENSE",
      accountId: w.wallet,
      categoryId: other,
      amount: "2500",
      date: "2026-02-09",
      description: "Baru",
      notes: "catatan",
    });
    expect(updated.date).toBe("2026-02-09");
    expect(updated.amount).toBe("2500.0000");
    expect(updated.description).toBe("Baru");
    expect(updated.notes).toBe("catatan");
    expect(updated.entries).toHaveLength(1);
    expect(updated.entries[0]).toMatchObject({ accountId: w.wallet, categoryName: "Belanja", amount: "-2500.0000" });
    expect(await balance(w.userId, w.bank)).toBe("0.0000");
    expect(await balance(w.userId, w.wallet)).toBe("-2500.0000");
    // tanggal entry ikut berubah (denormalisasi)
    const entry = await db.transactionEntry.findFirstOrThrow({ where: { transactionId: t.transaction.id } });
    expect(entry.transactionDate.toISOString().slice(0, 10)).toBe("2026-02-09");
    expect(await db.auditLog.count({ where: { entityId: t.transaction.id, action: "UPDATE" } })).toBe(1);
  });

  it("refund dapat dibalik lewat update (isRefund)", async () => {
    const w = await world();
    const t = await mkTx(w.userId, expense(w, "1000", "2026-02-01"));
    const u = await put(w, t.transaction.id, expense(w, "1000", "2026-02-01", { isRefund: true }));
    expect(u.isRefund).toBe(true);
    expect(await balance(w.userId, w.bank)).toBe("1000.0000");
  });

  it("mengubah type ditolak (422) dan data tidak berubah", async () => {
    const w = await world();
    const t = await mkTx(w.userId, expense(w, "1000", "2026-02-01"));
    const err = await catchError(() => put(w, t.transaction.id, income(w, "1000", "2026-02-01")));
    expect(err).toMatchObject({ status: 422 });
    expect(await balance(w.userId, w.bank)).toBe("-1000.0000");
    const tr = await mkTx(w.userId, transfer(w, "10", "2026-02-01"));
    expect(
      await catchError(() => put(w, tr.transaction.id, { type: "ADJUSTMENT", accountId: w.bank, amount: "10", date: "2026-02-01" })),
    ).toMatchObject({ status: 422 });
  });

  it("transfer: menambah, mengubah, lalu menghapus biaya", async () => {
    const w = await world();
    const t = await mkTx(w.userId, transfer(w, "10000", "2026-02-01"));
    const id = t.transaction.id;
    expect(await balance(w.userId, w.bank)).toBe("-10000.0000");

    let u = await put(w, id, transfer(w, "10000", "2026-02-01", { fee: "2500" }));
    expect(u.children.map((c) => c.amount)).toEqual(["2500.0000"]);
    expect(await balance(w.userId, w.bank)).toBe("-12500.0000");

    u = await put(w, id, transfer(w, "10000", "2026-02-01", { fee: "6500" }));
    expect(u.children.map((c) => c.amount)).toEqual(["6500.0000"]);
    expect(await balance(w.userId, w.bank)).toBe("-16500.0000");
    // fee lama di-soft-delete, bukan dihapus permanen
    expect(await db.transaction.count({ where: { parentId: id, deletedAt: { not: null } } })).toBe(1);

    u = await put(w, id, transfer(w, "10000", "2026-02-01"));
    expect(u.children).toHaveLength(0);
    expect(await balance(w.userId, w.bank)).toBe("-10000.0000");
    expect(await balance(w.userId, w.wallet)).toBe("10000.0000");

    // fee kembali via fee 0 → tetap tanpa biaya
    u = await put(w, id, transfer(w, "10000", "2026-02-01", { fee: "0" }));
    expect(u.children).toHaveLength(0);
  });

  it("mengganti akun asal transfer memindahkan biaya ke akun asal baru", async () => {
    const w = await world();
    const third = (await mkAccount(w.userId, "Cash", { type: "CASH" })).id;
    const t = await mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fee: "100" }));
    await put(w, t.transaction.id, transfer(w, "1000", "2026-02-01", { fromAccountId: third, toAccountId: w.wallet, fee: "100" }));
    expect(await balance(w.userId, w.bank)).toBe("0.0000");
    expect(await balance(w.userId, third)).toBe("-1100.0000");
    expect(await balance(w.userId, w.wallet)).toBe("1000.0000");
  });

  it("biaya anak tidak bisa diedit atau dihapus langsung (409)", async () => {
    const w = await world();
    const t = await mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fee: "100" }));
    const childId = t.transaction.children[0]!.id;
    expect(await catchError(() => put(w, childId, expense(w, "5", "2026-02-01")))).toMatchObject({ status: 409 });
    expect(await catchError(() => deleteTransaction(w.userId, childId))).toMatchObject({ status: 409 });
    expect(await balance(w.userId, w.bank)).toBe("-1100.0000");
  });

  it("penyesuaian hasil rekonsiliasi tidak bisa diedit (409) tetapi bisa dihapus", async () => {
    const w = await world();
    const check = await createBalanceCheck(
      w.userId,
      createBalanceCheckSchema.parse({ accountId: w.bank, checkedDate: "2026-02-01", actualBalance: "700", adjust: true }),
    );
    const adjId = check.adjustmentTransactionId!;
    expect(
      await catchError(() => put(w, adjId, { type: "ADJUSTMENT", accountId: w.bank, amount: "5", date: "2026-02-01" })),
    ).toMatchObject({ status: 409 });
    expect((await getTransaction(w.userId, adjId)).isReconciliationAdjustment).toBe(true);
    // Soft delete diizinkan; cek saldo terkait menjadi STALE.
    await deleteTransaction(w.userId, adjId);
    expect((await db.balanceCheck.findUniqueOrThrow({ where: { id: check.id } })).status).toBe("STALE");
    expect(await balance(w.userId, w.bank)).toBe("0.0000");
  });

  it("transaksi bertipe INVESTMENT/DEBT dikelola modul lain: update/hapus 409", async () => {
    const w = await world();
    const header = await createLedgerTransaction({
      userId: w.userId,
      type: "INVESTMENT",
      date: "2026-02-01" as never,
      entries: [{ accountId: w.bank, amount: "-1000" }],
    });
    expect(await catchError(() => put(w, header.id, expense(w, "1", "2026-02-01")))).toMatchObject({ status: 409 });
    expect(await catchError(() => deleteTransaction(w.userId, header.id))).toMatchObject({ status: 409 });
  });

  it("akun/kategori yang sudah diarsipkan tetap boleh dipakai transaksi yang sama, tetapi tidak untuk yang baru", async () => {
    const w = await world();
    const t = await mkTx(w.userId, expense(w, "1000", "2026-02-01"));
    await setAccountArchived(w.userId, w.bank, true);
    await setCategoryArchived(w.userId, w.food, true);
    const u = await put(w, t.transaction.id, expense(w, "1500", "2026-02-01"));
    expect(u.amount).toBe("1500.0000");
    // pindah ke akun arsip lain → ditolak
    await setAccountArchived(w.userId, w.wallet, true);
    expect(
      await catchError(() => put(w, t.transaction.id, expense(w, "1500", "2026-02-01", { accountId: w.wallet }))),
    ).toMatchObject({ status: 422 });
    // kategori arsip lain → ditolak
    const belanja = await catId(w.userId, "Belanja");
    await setCategoryArchived(w.userId, belanja, true);
    expect(
      await catchError(() => put(w, t.transaction.id, expense(w, "1500", "2026-02-01", { categoryId: belanja }))),
    ).toMatchObject({ status: 422 });
  });

  it("update gagal tidak mengubah apa pun (atomik)", async () => {
    const w = await world();
    const other = await world();
    const t = await mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fee: "100" }));
    const err = await catchError(() =>
      put(w, t.transaction.id, transfer(w, "2000", "2026-02-05", { toAccountId: other.bank, fee: "300" })),
    );
    expect(err).toMatchObject({ status: 404 });
    const after = await getTransaction(w.userId, t.transaction.id);
    expect(after.amount).toBe("1000.0000");
    expect(after.date).toBe("2026-02-01");
    expect(after.children.map((c) => c.amount)).toEqual(["100.0000"]);
    expect(await balance(w.userId, w.bank)).toBe("-1100.0000");
  });

  it("update transaksi yang tidak ada / terhapus / milik user lain: 404", async () => {
    const w = await world();
    const other = await world();
    const t = await mkTx(w.userId, expense(w, "1000", "2026-02-01"));
    expect(await catchError(() => updateTransaction(other.userId, t.transaction.id, updateTransactionSchema.parse(expense(other, "1", "2026-02-01"))))).toMatchObject({ status: 404 });
    await deleteTransaction(w.userId, t.transaction.id);
    expect(await catchError(() => put(w, t.transaction.id, expense(w, "1", "2026-02-01")))).toMatchObject({ status: 404 });
  });
});

// ---------------------------------------------------------------------------
describe("hapus & pulihkan", () => {
  it("hapus berantai ke biaya; restore mengembalikan keduanya", async () => {
    const w = await world();
    const t = await mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fee: "100" }));
    const id = t.transaction.id;
    await deleteTransaction(w.userId, id);
    const rows = await db.transaction.findMany({ where: { userId: w.userId } });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.deletedAt !== null)).toBe(true);
    expect(await balance(w.userId, w.bank)).toBe("0.0000");
    expect(await balance(w.userId, w.wallet)).toBe("0.0000");
    // tidak muncul di list normal, muncul di tampilan terhapus
    expect((await listTransactions(w.userId, listTransactionsQuery.parse({}))).total).toBe(0);
    const deleted = await listTransactions(w.userId, listTransactionsQuery.parse({ deleted: "true" }));
    expect(deleted.items.map((i) => i.id)).toContain(id);

    const restored = await restoreTransaction(w.userId, id);
    expect(restored.deletedAt).toBeNull();
    expect(restored.children).toHaveLength(1);
    expect(await balance(w.userId, w.bank)).toBe("-1100.0000");
    expect(await balance(w.userId, w.wallet)).toBe("1000.0000");
    const actions = (await db.auditLog.findMany({ where: { entityId: id }, orderBy: { createdAt: "asc" } })).map((a) => a.action);
    expect(actions).toEqual(["CREATE", "DELETE", "RESTORE"]);
  });

  it("restore tidak menghidupkan biaya lama yang sudah diganti saat edit", async () => {
    const w = await world();
    const t = await mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fee: "100" }));
    const id = t.transaction.id;
    await updateTransaction(w.userId, id, updateTransactionSchema.parse(transfer(w, "1000", "2026-02-01", { fee: "250" })));
    await deleteTransaction(w.userId, id);
    await restoreTransaction(w.userId, id);
    const back = await getTransaction(w.userId, id);
    expect(back.children.map((c) => c.amount)).toEqual(["250.0000"]);
    expect(await balance(w.userId, w.bank)).toBe("-1250.0000");
    expect(await db.transaction.count({ where: { parentId: id, deletedAt: { not: null } } })).toBe(1);
  });

  it("restore setelah biaya dihapus lewat edit (tanpa fee) tidak memunculkan biaya", async () => {
    const w = await world();
    const t = await mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fee: "100" }));
    const id = t.transaction.id;
    await updateTransaction(w.userId, id, updateTransactionSchema.parse(transfer(w, "1000", "2026-02-01")));
    await deleteTransaction(w.userId, id);
    await restoreTransaction(w.userId, id);
    expect((await getTransaction(w.userId, id)).children).toHaveLength(0);
    expect(await balance(w.userId, w.bank)).toBe("-1000.0000");
  });

  it("hapus dua kali / restore transaksi aktif / restore anak: 404 atau 409", async () => {
    const w = await world();
    const t = await mkTx(w.userId, transfer(w, "1000", "2026-02-01", { fee: "100" }));
    expect(await catchError(() => restoreTransaction(w.userId, t.transaction.id))).toMatchObject({ status: 404 });
    const childId = t.transaction.children[0]!.id;
    await deleteTransaction(w.userId, t.transaction.id);
    expect(await catchError(() => deleteTransaction(w.userId, t.transaction.id))).toMatchObject({ status: 404 });
    expect(await catchError(() => restoreTransaction(w.userId, childId))).toMatchObject({ status: 409 });
  });

  it("restore tetap berhasil walau akun sudah diarsipkan", async () => {
    const w = await world();
    const t = await mkTx(w.userId, expense(w, "1000", "2026-02-01"));
    await deleteTransaction(w.userId, t.transaction.id);
    await setAccountArchived(w.userId, w.bank, true);
    await restoreTransaction(w.userId, t.transaction.id);
    expect(await balance(w.userId, w.bank)).toBe("-1000.0000");
  });

  it("getTransaction untuk transaksi terhapus: 404 kecuali includeDeleted", async () => {
    const w = await world();
    const t = await mkTx(w.userId, expense(w, "1000", "2026-02-01"));
    await deleteTransaction(w.userId, t.transaction.id);
    expect(await catchError(() => getTransaction(w.userId, t.transaction.id))).toMatchObject({ status: 404 });
    expect((await getTransaction(w.userId, t.transaction.id, { includeDeleted: true })).deletedAt).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe("daftar transaksi", () => {
  let w: World;
  const ids: Record<string, string> = {};
  const q = (query: Record<string, string> = {}) => listTransactions(w.userId, listTransactionsQuery.parse(query));
  const descs = (list: { items: { description: string }[] }) => list.items.map((i) => i.description).sort();

  async function setup() {
    w = await world();
    const belanja = await catId(w.userId, "Belanja");
    const kopi = await catId(w.userId, "Kopi & Jajan", "Makanan & Minuman");
    const add = async (key: string, raw: Record<string, unknown>) => {
      ids[key] = (await mkTx(w.userId, raw)).transaction.id;
    };
    await add("t1", income(w, "10000000", "2026-03-01", { description: "Gaji Maret" }));
    await add("t2", expense(w, "50000", "2026-03-02", { accountId: w.wallet, description: "Nasi padang" }));
    await add("t3", expense(w, "200000", "2026-03-03", { categoryId: belanja, description: "Diskon 50% promo" }));
    await add("t4", expense(w, "25000", "2026-03-04", { accountId: w.wallet, categoryId: kopi, description: "Kopi_susu" }));
    await add("t5", transfer(w, "1000000", "2026-03-05", { fee: "2500", description: "Top up" }));
    await add("t6", { type: "ADJUSTMENT", accountId: w.bank, amount: "500", date: "2026-03-06", description: "Koreksi" });
    await add("t7", expense(w, "10000", "2026-03-07", { accountId: w.wallet, description: "Refund nasi", isRefund: true }));
  }

  it("tanpa filter: semua transaksi + biaya anak, default date_desc", async () => {
    await setup();
    const list = await q();
    expect(list.total).toBe(8);
    expect(list.page).toBe(1);
    expect(list.pageSize).toBe(25);
    expect(list.items[0]!.id).toBe(ids.t7);
    expect(list.totals).toEqual({ income: "10000000.0000", expense: "267500.0000" });
  });

  it("filter from/to inklusif", async () => {
    const list = await q({ from: "2026-03-03", to: "2026-03-05" });
    expect(descs(list)).toEqual(["Biaya: Top up", "Diskon 50% promo", "Kopi_susu", "Top up"]);
    expect((await q({ from: "2026-03-07" })).total).toBe(1);
    expect((await q({ to: "2026-03-01" })).total).toBe(1);
  });

  it("filter akun (transfer muncul di kedua akun)", async () => {
    const list = await q({ accountId: w.wallet });
    expect(descs(list)).toEqual(["Kopi_susu", "Nasi padang", "Refund nasi", "Top up"]);
  });

  it("filter kategori induk mencakup subkategori", async () => {
    const parent = await catId(w.userId, "Makanan & Minuman");
    expect(descs(await q({ categoryId: parent }))).toEqual(["Kopi_susu", "Nasi padang", "Refund nasi"]);
    const child = await catId(w.userId, "Makan di Luar", "Makanan & Minuman");
    expect(descs(await q({ categoryId: child }))).toEqual(["Nasi padang", "Refund nasi"]);
    const belanja = await catId(w.userId, "Belanja");
    expect(descs(await q({ categoryId: belanja }))).toEqual(["Diskon 50% promo"]);
  });

  it("filter type tunggal, daftar, dan tidak peka huruf besar/kecil", async () => {
    expect((await q({ type: "INCOME" })).total).toBe(1);
    expect((await q({ type: "EXPENSE" })).total).toBe(5); // 4 pengeluaran + biaya
    expect((await q({ type: "income,transfer" })).total).toBe(2);
    expect((await q({ type: "ADJUSTMENT" })).total).toBe(1);
  });

  it("pencarian ILIKE tidak peka huruf besar/kecil", async () => {
    expect(descs(await q({ q: "NASI" }))).toEqual(["Nasi padang", "Refund nasi"]);
    expect(descs(await q({ q: "top up" }))).toEqual(["Biaya: Top up", "Top up"]);
  });

  it("karakter % dan _ dicari secara literal", async () => {
    expect(descs(await q({ q: "50%" }))).toEqual(["Diskon 50% promo"]);
    expect(descs(await q({ q: "%" }))).toEqual(["Diskon 50% promo"]);
    expect(descs(await q({ q: "_" }))).toEqual(["Kopi_susu"]);
    expect(descs(await q({ q: "i_o" }))).toEqual([]); // jika _ wildcard, "Kopi_susu" tidak cocok juga; pastikan tidak error
    expect(descs(await q({ q: "Ko_i" }))).toEqual([]); // "Ko_i" tidak boleh cocok "Kopi" (wildcard)
    expect(descs(await q({ q: "\\" }))).toEqual([]);
  });

  it("pencarian juga mencakup catatan", async () => {
    const own = await world();
    await mkTx(own.userId, expense(own, "1", "2026-03-08", { notes: "titipan ibu", description: "Warung" }));
    const list = await listTransactions(own.userId, listTransactionsQuery.parse({ q: "titipan" }));
    expect(descs(list)).toEqual(["Warung"]);
  });

  it("rentang nominal memakai entry terbesar (mutlak)", async () => {
    expect(descs(await q({ minAmount: "1000000" }))).toEqual(["Gaji Maret", "Top up"]);
    expect(descs(await q({ maxAmount: "25000" }))).toEqual(["Biaya: Top up", "Kopi_susu", "Koreksi", "Refund nasi"]);
    expect(descs(await q({ minAmount: "25000", maxAmount: "50000" }))).toEqual(["Kopi_susu", "Nasi padang"]);
  });

  it("urutan: amount_desc/asc dan date_asc", async () => {
    expect((await q({ sort: "amount_desc" })).items[0]!.id).toBe(ids.t1);
    expect((await q({ sort: "amount_asc" })).items[0]!.id).toBe(ids.t6);
    expect((await q({ sort: "date_asc" })).items[0]!.id).toBe(ids.t1);
    const dates = (await q({ sort: "date_asc" })).items.map((i) => i.date);
    expect(dates).toEqual([...dates].sort());
  });

  it("paginasi: total tetap, halaman tidak tumpang tindih", async () => {
    const p1 = await q({ pageSize: "3", page: "1" });
    const p2 = await q({ pageSize: "3", page: "2" });
    const p3 = await q({ pageSize: "3", page: "3" });
    const p4 = await q({ pageSize: "3", page: "4" });
    expect([p1.total, p2.total, p3.total]).toEqual([8, 8, 8]);
    expect([p1.items.length, p2.items.length, p3.items.length, p4.items.length]).toEqual([3, 3, 2, 0]);
    const all = [...p1.items, ...p2.items, ...p3.items].map((i) => i.id);
    expect(new Set(all).size).toBe(8);
    expect(p4.total).toBe(8); // total dari agregat, tetap benar untuk halaman di luar rentang
  });

  it("totals mengikuti filter (bukan hanya halaman)", async () => {
    expect((await q({ from: "2026-03-02", to: "2026-03-04" })).totals).toEqual({ income: "0.0000", expense: "275000.0000" });
    expect((await q({ minAmount: "1000000" })).totals).toEqual({ income: "10000000.0000", expense: "0.0000" });
    expect((await q({ pageSize: "1" })).totals).toEqual({ income: "10000000.0000", expense: "267500.0000" });
  });

  it("tampilan terhapus hanya berisi yang terhapus", async () => {
    await deleteTransaction(w.userId, ids.t2!);
    const deleted = await q({ deleted: "true" });
    expect(descs(deleted)).toEqual(["Nasi padang"]);
    expect((await q()).items.map((i) => i.id)).not.toContain(ids.t2);
    expect((await q()).total).toBe(7);
  });

  it("filter akun/kategori milik user lain tidak mengembalikan apa pun", async () => {
    const other = await world();
    expect((await q({ accountId: other.bank })).total).toBe(0);
    expect((await q({ categoryId: other.food })).total).toBe(0);
  });

  it("item memuat nama akun, kategori & induk kategori", async () => {
    const item = (await q({ q: "Refund nasi" })).items[0]!;
    expect(item.entries[0]).toMatchObject({
      accountName: "GoPay",
      categoryName: "Makan di Luar",
      parentCategoryName: "Makanan & Minuman",
      currency: "IDR",
    });
  });
});

describe("saldo akun baru dengan createAccount langsung", () => {
  it("openingDate default adalah hari ini dan saldo langsung terhitung", async () => {
    const userId = await makeUser("open3");
    users.push(userId);
    const acc = await createAccount(userId, createAccountSchema.parse({ name: "X", type: "CASH", openingBalance: "100" }));
    expect(acc.balance).toBe("100.0000");
  });
});
