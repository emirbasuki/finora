/**
 * Regresi untuk temuan review Tahap 7: progres utang berpresisi tinggi, jadwal flat terlalu kecil,
 * banjir notifikasi cicilan terlambat, tanggal mulai utang vs jadwal, pemulihan transfer goal,
 * dan perpanjangan endDate transaksi berulang yang sudah selesai.
 */
import { afterAll, describe, expect, it } from "vitest";
import { formatPercent } from "@/lib/money";
import { createDebtSchema, debtPaymentSchema, updateDebtSchema } from "@/server/modules/debts/debts.schema";
import { addDebtPayment, createDebt, evaluateDebtDue, getDebt, updateDebt } from "@/server/modules/debts/debts.service";
import { contributionSchema, createGoalSchema } from "@/server/modules/goals/goals.schema";
import { addContribution, createGoal, deleteContribution } from "@/server/modules/goals/goals.service";
import { createRecurringSchema, updateRecurringSchema } from "@/server/modules/recurring/recurring.schema";
import { createRecurring, updateRecurring } from "@/server/modules/recurring/recurring.service";
import { restoreTransaction } from "@/server/modules/transactions/transactions.service";
import { catchError } from "../support/factories";
import { catId, d, db, makeUser, mkAccount, removeUsers } from "../support/finance";

const users: string[] = [];
afterAll(async () => {
  await removeUsers(users);
  await db.$disconnect();
});

async function world(label: string) {
  const userId = await makeUser(label);
  users.push(userId);
  const bank = (await mkAccount(userId, "BCA", { opening: "100000000", openingDate: "2020-01-01" })).id;
  const savings = (await mkAccount(userId, "Tabungan", { type: "SAVINGS", opening: "0", openingDate: "2020-01-01" })).id;
  return { userId, bank, savings };
}

describe("utang", () => {
  it("progres yang sangat kecil dibulatkan 4 desimal dan aman diformat", async () => {
    const w = await world("fix-progress");
    const debt = await createDebt(
      w.userId,
      createDebtSchema.parse({ kind: "PAYABLE", counterparty: "KPR", principal: "50000000", startDate: "2026-01-01" }),
    );
    await addDebtPayment(
      w.userId,
      debt.id,
      debtPaymentSchema.parse({ accountId: w.bank, paymentDate: "2026-02-01", principalAmount: "1000" }),
    );
    const view = await getDebt(w.userId, debt.id);
    expect(view.remaining).toBe("49999000.0000");
    // 1 − 49.999.000/50.000.000 = 0,00002 → 0,0000 setelah dibulatkan; float mentahnya > 20 desimal.
    expect(view.progress).toBe(0);
    expect(() => formatPercent(String(view.progress), 0)).not.toThrow();
  });

  it("menolak jadwal flat yang membuat cicilan ≤ 0 dengan pesan yang jelas", async () => {
    const w = await world("fix-flat");
    const err = await catchError(() =>
      createDebt(
        w.userId,
        createDebtSchema.parse({
          kind: "PAYABLE",
          counterparty: "Teman",
          principal: "100",
          startDate: "2026-01-01",
          schedule: { type: "FLAT", count: 40, firstDueDate: "2026-02-01" },
        }),
      ),
    );
    expect(err).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(String((err as Error).message)).toContain("40 cicilan");
  });

  it("utang lama dengan banyak cicilan lewat hanya memicu satu notifikasi terlambat", async () => {
    const w = await world("fix-overdue");
    const debt = await createDebt(
      w.userId,
      createDebtSchema.parse({
        kind: "PAYABLE",
        counterparty: "KTA lama",
        principal: "8000000",
        startDate: "2026-01-01",
        schedule: { type: "FLAT", count: 8, firstDueDate: "2026-01-10" },
      }),
    );
    // Per 1 Sep 2026: cicilan 10 Jan–10 Agt sudah lewat semua, cicilan 10 Sep belum dalam jendela 3 hari.
    expect(await evaluateDebtDue(w.userId, { today: d("2026-09-01") })).toBe(1);
    const first = (await getDebt(w.userId, debt.id)).installments[0]!;
    const keys = await db.notification.findMany({ where: { userId: w.userId, type: "DEBT_DUE" }, select: { dedupeKey: true } });
    expect(keys.map((k) => k.dedupeKey)).toEqual([`debt-overdue:${first.id}`]);
    expect(await evaluateDebtDue(w.userId, { today: d("2026-09-02") })).toBe(0);
  });

  it("menolak memajukan tanggal mulai melewati cicilan pertama", async () => {
    const w = await world("fix-start");
    const debt = await createDebt(
      w.userId,
      createDebtSchema.parse({
        kind: "PAYABLE",
        counterparty: "Leasing",
        principal: "3000000",
        startDate: "2026-01-01",
        schedule: { type: "FLAT", count: 3, firstDueDate: "2026-02-01" },
      }),
    );
    expect(
      await catchError(() => updateDebt(w.userId, debt.id, updateDebtSchema.parse({ startDate: "2026-03-01" }))),
    ).toMatchObject({ code: "VALIDATION_ERROR" });
    // Mundur tetap boleh.
    const ok = await updateDebt(w.userId, debt.id, updateDebtSchema.parse({ startDate: "2025-12-15" }));
    expect(ok.startDate).toBe("2025-12-15");
  });
});

describe("tujuan tabungan", () => {
  it("transfer milik kontribusi yang sudah dihapus tidak bisa dipulihkan dari /transactions", async () => {
    const w = await world("fix-goal-restore");
    const goal = await createGoal(
      w.userId,
      createGoalSchema.parse({ name: "Liburan", targetAmount: "5000000", linkedAccountId: w.savings }),
    );
    const after = await addContribution(
      w.userId,
      goal.id,
      contributionSchema.parse({ date: "2026-06-01", direction: "DEPOSIT", amount: "500000", withTransfer: true, counterAccountId: w.bank }),
    );
    const contributionId = after.contributions[0]!.id;
    const row = await db.savingsContribution.findUniqueOrThrow({ where: { id: contributionId } });
    await deleteContribution(w.userId, goal.id, contributionId);
    expect(await catchError(() => restoreTransaction(w.userId, row.transactionId!))).toMatchObject({ code: "CONFLICT" });
    const tx = await db.transaction.findUniqueOrThrow({ where: { id: row.transactionId! } });
    expect(tx.deletedAt).not.toBeNull();
  });
});

describe("transaksi berulang", () => {
  it("memperpanjang endDate aturan yang sudah selesai tidak membuat transaksi mundur", async () => {
    const w = await world("fix-reopen");
    const bills = await catId(w.userId, "Tagihan & Utilitas");
    const base = {
      type: "EXPENSE",
      accountId: w.bank,
      categoryId: bills,
      amount: "100000",
      description: "Iuran",
      frequency: "MONTHLY",
      startDate: "2026-01-10",
    };
    const today = d("2026-06-15");
    const rule = await createRecurring(
      w.userId,
      createRecurringSchema.parse({ ...base, endDate: "2026-03-10", backfill: true }),
      { today },
    );
    const count = () => db.transaction.count({ where: { recurringId: rule.id } });
    expect(await count()).toBe(3); // Jan, Feb, Mar
    expect(rule.status).toBe("FINISHED");

    const reopened = await updateRecurring(
      w.userId,
      rule.id,
      updateRecurringSchema.parse({ ...base, endDate: "2026-12-31" }),
      { today },
    );
    // Apr–Jun tidak dibuat diam-diam; lanjut dari kejadian berikutnya setelah hari ini.
    expect(await count()).toBe(3);
    expect(reopened.nextRunDate).toBe("2026-07-10");
    expect(reopened.status).toBe("ACTIVE");
  });
});
