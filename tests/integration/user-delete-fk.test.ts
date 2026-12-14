import { afterAll, describe, expect, it } from "vitest";
import { toDbDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { createInvestmentSchema, investmentTxSchema, priceSchema } from "@/server/modules/investments/investments.schema";
import { addInvestmentTransaction, createInvestment, upsertAssetPrice } from "@/server/modules/investments/investments.service";
import { writeLedgerTransaction } from "@/server/modules/ledger/write";
import { catchError } from "../support/factories";
import { catId, d, db, makeUser, mkAccount } from "../support/finance";

const users: string[] = [];
afterAll(async () => {
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.$disconnect();
});

describe("hapus user (cascade) dengan data perencanaan", () => {
  it("berhasil walau punya budget, tujuan tabungan, dan utang berpembayaran", async () => {
    const userId = await makeUser("fk");
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "1000000", openingDate: "2020-01-01" })).id;
    const food = await catId(userId, "Hiburan");

    const budget = await db.budget.create({
      data: { userId, name: "B", periodType: "MONTHLY", startDate: toDbDate(d("2026-01-01")), amount: "100000" },
    });
    await db.budgetCategory.create({ data: { budgetId: budget.id, categoryId: food } });

    const goal = await db.savingsGoal.create({ data: { userId, name: "G", targetAmount: "1000" } });
    const { debtId, payTx } = await db.$transaction(async (tx) => {
      const disb = await writeLedgerTransaction(tx, {
        userId, type: "DEBT", date: d("2026-01-01"), description: "cair", source: "MANUAL",
        entries: [{ accountId: bank, categoryId: null, amount: money("500000") }],
      });
      const debt = await tx.debt.create({
        data: {
          userId, kind: "PAYABLE", counterparty: "KTA", principal: "500000", startDate: toDbDate(d("2026-01-01")),
          accountId: bank, disbursementTransactionId: disb,
        },
      });
      const pay = await writeLedgerTransaction(tx, {
        userId, type: "DEBT", date: d("2026-02-01"), description: "bayar", source: "MANUAL",
        entries: [{ accountId: bank, categoryId: null, amount: money("-100000") }],
      });
      await tx.debtPayment.create({
        data: { debtId: debt.id, userId, paymentDate: toDbDate(d("2026-02-01")), principalAmount: "100000", transactionId: pay },
      });
      // Pembayaran bunga saja: transaction_id menunjuk EXPENSE; plus piutang dengan pembayaran dan anak bunga.
      const interestCat = (await tx.category.findFirstOrThrow({ where: { userId, systemKey: "INTEREST_EXPENSE" } })).id;
      const incomeCat = (await tx.category.findFirstOrThrow({ where: { userId, systemKey: "INTEREST_INCOME" } })).id;
      const interestTx = await writeLedgerTransaction(tx, {
        userId, type: "EXPENSE", date: d("2026-03-01"), description: "bunga", source: "MANUAL",
        entries: [{ accountId: bank, categoryId: interestCat, amount: money("-5000") }],
      });
      await tx.debtPayment.create({
        data: { debtId: debt.id, userId, paymentDate: toDbDate(d("2026-03-01")), principalAmount: "0", interestAmount: "5000", transactionId: interestTx },
      });
      const recvDisb = await writeLedgerTransaction(tx, {
        userId, type: "DEBT", date: d("2026-01-05"), description: "pinjamkan", source: "MANUAL",
        entries: [{ accountId: bank, categoryId: null, amount: money("-200000") }],
      });
      const recv = await tx.debt.create({
        data: {
          userId, kind: "RECEIVABLE", counterparty: "Teman", principal: "200000", startDate: toDbDate(d("2026-01-05")),
          accountId: bank, disbursementTransactionId: recvDisb,
        },
      });
      const recvPay = await writeLedgerTransaction(tx, {
        userId, type: "DEBT", date: d("2026-02-05"), description: "terima", source: "MANUAL",
        entries: [{ accountId: bank, categoryId: null, amount: money("50000") }],
      });
      await writeLedgerTransaction(tx, {
        userId, type: "INCOME", date: d("2026-02-05"), description: "bunga", source: "MANUAL", parentId: recvPay,
        entries: [{ accountId: bank, categoryId: incomeCat, amount: money("1000") }],
      });
      await tx.debtPayment.create({
        data: { debtId: recv.id, userId, paymentDate: toDbDate(d("2026-02-05")), principalAmount: "50000", interestAmount: "1000", transactionId: recvPay },
      });
      await tx.savingsContribution.create({
        data: { goalId: goal.id, userId, amount: "10", contributionDate: toDbDate(d("2026-02-01")), transactionId: null },
      });
      return { debtId: debt.id, payTx: pay };
    });
    expect(debtId).toBeTruthy();
    expect(payTx).toBeTruthy();

    await db.user.delete({ where: { id: userId } });
    expect(await db.user.count({ where: { id: userId } })).toBe(0);
    expect(await db.debt.count({ where: { userId } })).toBe(0);
    expect(await db.debtPayment.count({ where: { userId } })).toBe(0);
    expect(await db.budgetCategory.count({ where: { budgetId: budget.id } })).toBe(0);
    expect(await db.transaction.count({ where: { userId } })).toBe(0);
  });

  it("kategori yang dipakai budget tetap tidak bisa dihapus", async () => {
    const userId = await makeUser("fk2");
    users.push(userId);
    const cat = await catId(userId, "Hiburan");
    const budget = await db.budget.create({
      data: { userId, name: "B", periodType: "MONTHLY", startDate: toDbDate(d("2026-01-01")), amount: "100000" },
    });
    await db.budgetCategory.create({ data: { budgetId: budget.id, categoryId: cat } });
    const err = await catchError(() => db.category.delete({ where: { id: cat } }));
    expect(err).toBeTruthy();
    expect(await db.category.count({ where: { id: cat } })).toBe(1);

    // Setelah budget dihapus, kategori boleh dihapus.
    await db.budget.delete({ where: { id: budget.id } });
    await db.category.delete({ where: { id: cat } });
    expect(await db.category.count({ where: { id: cat } })).toBe(0);
  });

  it("berhasil walau punya aset investasi (BUY, SELL, dividen, split, harga) dan kurs", async () => {
    const userId = await makeUser("fk-inv");
    users.push(userId);
    const rdn = (await mkAccount(userId, "RDN", { type: "INVESTMENT", opening: "10000000", openingDate: "2020-01-01" })).id;
    const asset = await createInvestment(
      userId,
      createInvestmentSchema.parse({ accountId: rdn, assetClass: "ID_STOCK", symbol: "bbca", name: "BBCA" }),
    );
    for (const raw of [
      { type: "BUY", date: "2026-01-05", quantity: "200", price: "9000" },
      { type: "SELL", date: "2026-01-10", quantity: "100", price: "10000" },
      { type: "DIVIDEND", date: "2026-02-01", grossAmount: "50000" },
      { type: "SPLIT", date: "2026-02-10", ratio: "2" },
    ]) {
      await addInvestmentTransaction(userId, asset.id, investmentTxSchema.parse(raw));
    }
    await upsertAssetPrice(userId, asset.id, priceSchema.parse({ date: "2026-02-11", price: "5000" }));
    await db.fxRate.create({
      data: { userId, baseCurrency: "USD", quoteCurrency: "IDR", rate: "16000", asOfDate: toDbDate(d("2026-01-01")) },
    });
    expect(await db.investmentTransaction.count({ where: { userId } })).toBe(4);

    await db.user.delete({ where: { id: userId } });
    expect(await db.user.count({ where: { id: userId } })).toBe(0);
    expect(await db.investment.count({ where: { userId } })).toBe(0);
    expect(await db.investmentTransaction.count({ where: { userId } })).toBe(0);
    expect(await db.assetPrice.count({ where: { investmentId: asset.id } })).toBe(0);
    expect(await db.fxRate.count({ where: { userId } })).toBe(0);
    expect(await db.transaction.count({ where: { userId } })).toBe(0);
  });
});
