/**
 * Uji end-to-end Tahap 7. Angka harapan dihitung manual (lihat komentar) dan dicocokkan dengan
 * query SQL mentah ke buku besar, bukan dengan helper service yang diuji.
 * Semua tanggal tetap (opts.today / ref), kecuali dashboard yang memakai rentang kustom di masa lalu.
 */
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { dashboardQuery } from "@/server/modules/dashboard/dashboard.schema";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";
import { budgetInputSchema } from "@/server/modules/budgets/budgets.schema";
import { createBudget, evaluateBudgetAlerts, getBudgetProgress } from "@/server/modules/budgets/budgets.service";
import { createDebtSchema, debtPaymentSchema } from "@/server/modules/debts/debts.schema";
import { addDebtPayment, createDebt, deleteDebtPayment, getDebt } from "@/server/modules/debts/debts.service";
import { contributionSchema, createGoalSchema, updateGoalSchema } from "@/server/modules/goals/goals.schema";
import { addContribution, createGoal, getGoal, updateGoal } from "@/server/modules/goals/goals.service";
import { createRecurringSchema } from "@/server/modules/recurring/recurring.schema";
import { createRecurring, getRecurring, runRecurringForUser } from "@/server/modules/recurring/recurring.service";
import { balance, catId, d, db, makeUser, mkAccount, mkTx, removeUsers, sysCatId } from "../support/finance";

const users: string[] = [];
const m = (n: number) => n.toFixed(4);

afterAll(async () => {
  await removeUsers(users);
  await db.$disconnect();
});
afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Oracle SQL mentah (tanpa helper service)
// ---------------------------------------------------------------------------

/** Σ amount entry pada akun, hanya transaksi yang tidak dihapus (saldo per akhir `asOf`). */
async function rawAccountSum(userId: string, accountId: string, asOf = "2999-12-31"): Promise<string> {
  const rows = await db.$queryRaw<{ s: string }[]>`
    SELECT COALESCE(SUM(e.amount), 0)::text AS s
    FROM transaction_entries e
    JOIN transactions t ON t.id = e.transaction_id AND t.user_id = e.user_id AND t.transaction_date = e.transaction_date
    WHERE e.user_id = ${userId}::uuid AND e.account_id = ${accountId}::uuid
      AND t.deleted_at IS NULL AND e.transaction_date <= ${asOf}::date`;
  return Number(rows[0]!.s).toFixed(4);
}

/** Pengeluaran bersih (refund mengurangi) kategori-kategori tertentu pada rentang tanggal inklusif. */
async function rawExpense(userId: string, categoryIds: string[], from: string, to: string): Promise<string> {
  const rows = await db.$queryRaw<{ s: string }[]>`
    SELECT COALESCE(-SUM(e.amount), 0)::text AS s
    FROM transaction_entries e
    JOIN transactions t ON t.id = e.transaction_id AND t.user_id = e.user_id AND t.transaction_date = e.transaction_date
    WHERE e.user_id = ${userId}::uuid AND t.deleted_at IS NULL AND t.type::text = 'EXPENSE'
      AND e.category_id = ANY(${categoryIds}::uuid[])
      AND e.transaction_date BETWEEN ${from}::date AND ${to}::date`;
  return Number(rows[0]!.s).toFixed(4);
}

const dateStrings = (rows: { transactionDate: Date }[]) => rows.map((r) => r.transactionDate.toISOString().slice(0, 10));

// ---------------------------------------------------------------------------
// 1. Budget bulanan berjangkar tanggal 25 + subkategori + refund + batas periode
// ---------------------------------------------------------------------------

describe("E2E budget bulanan tanggal 25", () => {
  it("terpakai per periode cocok dengan ledger mentah; peringatan WARNING lalu EXCEEDED tanpa duplikat", async () => {
    const userId = await makeUser("e2e-bud");
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "50000000", openingDate: "2020-01-01" })).id;
    const food = await catId(userId, "Makanan & Minuman");
    const eatOut = await catId(userId, "Makan di Luar", "Makanan & Minuman");
    const coffee = await catId(userId, "Kopi & Jajan", "Makanan & Minuman");
    const fun = await catId(userId, "Hiburan");
    const bills = await catId(userId, "Tagihan & Utilitas");
    const tx = (categoryId: string, amount: string, date: string, extra: Record<string, unknown> = {}) =>
      mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId, amount, date, ...extra });

    await tx(eatOut, "111000", "2026-03-24"); // periode sebelumnya
    await tx(eatOut, "200000", "2026-03-25"); // batas awal (masuk)
    await tx(food, "100000", "2026-04-01"); // langsung di induk
    await tx(fun, "300000", "2026-04-02");
    await tx(eatOut, "40000", "2026-04-03", { isRefund: true }); // refund mengurangi
    const gone = await tx(eatOut, "5000", "2026-04-05");
    await tx(bills, "999000", "2026-04-10"); // kategori di luar budget
    await tx(coffee, "50000", "2026-04-24"); // batas akhir (masuk)
    await tx(coffee, "77000", "2026-04-25"); // periode berikutnya
    const { deleteTransaction } = await import("@/server/modules/transactions/transactions.service");
    await deleteTransaction(userId, gone.transaction.id);

    const budget = await createBudget(
      userId,
      budgetInputSchema.parse({
        name: "Bulanan",
        periodType: "MONTHLY",
        startDate: "2026-01-25",
        amount: "1000000",
        categories: [{ categoryId: food }, { categoryId: fun, amount: "250000" }],
      }),
    );
    const scope = [food, eatOut, coffee, fun];

    // Periode 25 Mar – 24 Apr: 200 + 100 + 300 − 40 + 50 = 610.000.
    const p = await getBudgetProgress(userId, budget.id, d("2026-04-10"));
    expect(p.period).toMatchObject({ start: "2026-03-25", end: "2026-04-24", phase: "ACTIVE" });
    expect(p.spent).toBe(m(610000));
    expect(p.spent).toBe(await rawExpense(userId, scope, "2026-03-25", "2026-04-24"));
    expect(p.remaining).toBe(m(390000));
    expect(p.ratio).toBeCloseTo(0.61, 6);
    expect(p.status).toBe("OK");
    // Per baris: Makanan (+anak) = 200 + 100 − 40 + 50 = 310.000; Hiburan 300.000 > batas 250.000.
    const rowFood = p.categories.find((c) => c.categoryId === food)!;
    const rowFun = p.categories.find((c) => c.categoryId === fun)!;
    expect(rowFood.spent).toBe(m(310000));
    expect(rowFun.spent).toBe(m(300000));
    expect(rowFun.status).toBe("EXCEEDED");
    expect(rowFun.ratio).toBeCloseTo(1.2, 6);

    // Tepat di batas: 24 Apr masih periode ini, 25 Apr periode baru, 24 Mar periode lama.
    expect((await getBudgetProgress(userId, budget.id, d("2026-04-24"))).spent).toBe(m(610000));
    const next = await getBudgetProgress(userId, budget.id, d("2026-04-25"));
    expect(next.period).toMatchObject({ start: "2026-04-25", end: "2026-05-24" });
    expect(next.spent).toBe(m(77000));
    expect(next.spent).toBe(await rawExpense(userId, scope, "2026-04-25", "2026-05-24"));
    const prev = await getBudgetProgress(userId, budget.id, d("2026-03-24"));
    expect(prev.period).toMatchObject({ start: "2026-02-25", end: "2026-03-24" });
    expect(prev.spent).toBe(m(111000));

    // Peringatan: hanya baris Hiburan melebihi batas.
    const notes = () => db.notification.findMany({ where: { userId, type: { in: ["BUDGET_WARNING", "BUDGET_EXCEEDED"] } } });
    expect(await evaluateBudgetAlerts(userId, { today: d("2026-04-10") })).toBe(1);
    expect(await evaluateBudgetAlerts(userId, { today: d("2026-04-10") })).toBe(0);
    let all = await notes();
    expect(all).toHaveLength(1);
    expect(all[0]!.dedupeKey).toBe(`budget:${budget.id}:${fun}:2026-03-25:exceeded`);

    // +300.000 → 910.000 (91%) ⇒ WARNING.
    await tx(eatOut, "300000", "2026-04-11");
    expect((await getBudgetProgress(userId, budget.id, d("2026-04-11"))).status).toBe("WARNING");
    expect(await evaluateBudgetAlerts(userId, { today: d("2026-04-11") })).toBe(1);
    // +100.000 → 1.010.000 ⇒ EXCEEDED; WARNING lama tidak digandakan.
    await tx(eatOut, "100000", "2026-04-12");
    const over = await getBudgetProgress(userId, budget.id, d("2026-04-12"));
    expect(over.spent).toBe(m(1010000));
    expect(over.spent).toBe(await rawExpense(userId, scope, "2026-03-25", "2026-04-24"));
    expect(over.status).toBe("EXCEEDED");
    expect(await evaluateBudgetAlerts(userId, { today: d("2026-04-12") })).toBe(1);
    expect(await evaluateBudgetAlerts(userId, { today: d("2026-04-12") })).toBe(0);
    all = await notes();
    expect(all.map((n) => n.dedupeKey).sort()).toEqual(
      [
        `budget:${budget.id}:${fun}:2026-03-25:exceeded`,
        `budget:${budget.id}:2026-03-25:warning`,
        `budget:${budget.id}:2026-03-25:exceeded`,
      ].sort(),
    );
  });
});

// ---------------------------------------------------------------------------
// 2. Goal dengan setoran/penarikan bertransfer + estimasi tanggal tetap
// ---------------------------------------------------------------------------

describe("E2E savings goal", () => {
  it("terkumpul, kebutuhan/bulan, rata-rata 3 bulan, estimasi, dan saldo akun cocok dengan ledger", async () => {
    const userId = await makeUser("e2e-goal");
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "10000000", openingDate: "2020-01-01" })).id;
    const savings = (await mkAccount(userId, "Tabungan", { type: "SAVINGS", opening: "0", openingDate: "2020-01-01" })).id;
    const TODAY = d("2026-06-15");

    const goal = await createGoal(
      userId,
      createGoalSchema.parse({ name: "Rumah", targetAmount: "6000000", deadline: "2026-12-15", linkedAccountId: savings }),
    );
    const c = (direction: "DEPOSIT" | "WITHDRAWAL", amount: string, date: string) =>
      addContribution(userId, goal.id, contributionSchema.parse({ direction, amount, date, withTransfer: true, counterAccountId: bank }));
    await c("DEPOSIT", "900000", "2026-03-15"); // tepat di batas bawah jendela: tidak masuk rata-rata
    await c("DEPOSIT", "1500000", "2026-04-10");
    await c("DEPOSIT", "600000", "2026-05-20");
    await c("WITHDRAWAL", "300000", "2026-06-01");
    await c("DEPOSIT", "300000", "2026-06-15"); // hari ini: masuk jendela

    // Terkumpul = 900 + 1.500 + 600 − 300 + 300 = 3.000.000; kurang 3.000.000.
    const v = await getGoal(userId, goal.id, { today: TODAY });
    expect(v.collected).toBe(m(3000000));
    expect(v.shortfall).toBe(m(3000000));
    expect(v.status).toBe("ACTIVE");
    expect(v.monthsLeft).toBe(6);
    expect(v.requiredPerMonth).toBe(m(500000));
    // Jendela (15 Mar, 15 Jun]: 1.500 + 600 − 300 + 300 = 2.100.000 / 3 = 700.000.
    expect(v.avg3m).toBe(m(700000));
    // ceil(3.000.000 / 700.000) = ceil(4,2857) = 5 bulan → 15 Nov 2026 ≤ tenggat ⇒ on track.
    expect(v.estimatedDate).toBe("2026-11-15");
    expect(v.onTrack).toBe(true);

    // Ledger mentah: tabungan +3.000.000, BCA −3.000.000; ada 5 transfer.
    expect(await rawAccountSum(userId, savings)).toBe(m(3000000));
    expect(await rawAccountSum(userId, bank)).toBe(m(7000000));
    expect(await balance(userId, savings)).toBe(m(3000000));
    expect(await db.transaction.count({ where: { userId, type: "TRANSFER", deletedAt: null } })).toBe(5);

    // Tenggat dimajukan ke 15 Okt: kebutuhan 750.000/bln (4 bulan), estimasi 15 Nov > tenggat ⇒ tidak on track.
    await updateGoal(userId, goal.id, updateGoalSchema.parse({ deadline: "2026-10-15" }));
    const late = await getGoal(userId, goal.id, { today: TODAY });
    expect(late.monthsLeft).toBe(4);
    expect(late.requiredPerMonth).toBe(m(750000));
    expect(late.estimatedDate).toBe("2026-11-15");
    expect(late.onTrack).toBe(false);

    // Target diturunkan ke 3.000.000 → ACHIEVED (sekali notifikasi), tanpa estimasi.
    await updateGoal(userId, goal.id, updateGoalSchema.parse({ targetAmount: "3000000" }));
    const done = await getGoal(userId, goal.id, { today: TODAY });
    expect(done.status).toBe("ACHIEVED");
    expect(done.shortfall).toBe(m(0));
    expect(done.estimatedDate).toBeNull();
    expect(done.onTrack).toBe(true);
    expect(await db.notification.count({ where: { userId, type: "GOAL_ACHIEVED" } })).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 3. Utang FLAT 12x, bunga 12%, tiga pembayaran
// ---------------------------------------------------------------------------

describe("E2E utang FLAT 12x bunga 12%", () => {
  it("sisa, status cicilan, bunga di dashboard, net worth tetap, dan ledger mentah", async () => {
    const userId = await makeUser("e2e-debt");
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "20000000", openingDate: "2020-01-01" })).id;
    const dash = (to: string) => getDashboard(userId, dashboardQuery.parse({ period: "custom", from: "2026-01-01", to }));

    const debt = await createDebt(
      userId,
      createDebtSchema.parse({
        kind: "PAYABLE",
        counterparty: "KTA",
        principal: "12000000",
        interestRate: "12",
        startDate: "2026-01-10",
        disbursementAccountId: bank,
        schedule: { type: "FLAT", count: 12, firstDueDate: "2026-02-10" },
      }),
    );
    // Cicilan = 12.000.000/12 + 12.000.000 × 12% / 12 = 1.000.000 + 120.000 = 1.120.000; total 13.440.000.
    expect(debt.installments).toHaveLength(12);
    expect(debt.installments.every((i) => i.amount === m(1120000))).toBe(true);
    expect(debt.installments.reduce((s, i) => s + Number(i.amount), 0)).toBe(13440000);
    expect(debt.installments[11]!.dueDate).toBe("2027-01-10");

    // Pencairan: kas naik, utang naik ⇒ net worth tetap 20.000.000.
    const atStart = await dash("2026-01-10");
    expect(atStart.wealth.debtPayable).toBe(m(12000000));
    expect(atStart.wealth.totalAssets).toBe(m(32000000));
    expect(atStart.wealth.totalLiabilities).toBe(m(12000000));
    expect(atStart.wealth.netWorth).toBe(m(20000000));
    expect(atStart.flow.income).toBe(m(0));

    const pay = (raw: Record<string, unknown>) => addDebtPayment(userId, debt.id, debtPaymentSchema.parse({ accountId: bank, ...raw }));
    const [i1, i2] = debt.installments;
    await pay({ paymentDate: "2026-02-10", principalAmount: "1000000", interestAmount: "120000", installmentId: i1!.id });
    await pay({ paymentDate: "2026-03-10", principalAmount: "500000", interestAmount: "120000", installmentId: i2!.id }); // sebagian
    const last = await pay({ paymentDate: "2026-03-20", interestAmount: "50000", installmentId: i2!.id }); // bunga saja

    // Sisa = 12.000.000 − 1.000.000 − 500.000 = 10.500.000; bunga dibayar 120 + 120 + 50 = 290.000.
    const view = await getDebt(userId, debt.id, { today: d("2026-03-25") });
    expect(view.remaining).toBe(m(10500000));
    expect(view.paidPrincipal).toBe(m(1500000));
    expect(view.paidInterest).toBe(m(290000));
    expect(view.progress).toBeCloseTo(0.125, 6);
    expect(view.status).toBe("ACTIVE");
    // Cicilan 1 lunas; cicilan 2 terbayar 620.000 + 50.000 = 670.000 < 1.120.000 dan lewat tempo ⇒ OVERDUE; cicilan 3 DUE.
    expect(view.installments[0]).toMatchObject({ paidAmount: m(1120000), status: "PAID" });
    expect(view.installments[1]).toMatchObject({ paidAmount: m(670000), status: "OVERDUE" });
    expect(view.installments[2]).toMatchObject({ paidAmount: m(0), status: "DUE" });

    // Ledger mentah: 20.000.000 + 12.000.000 − (1.120.000 + 620.000 + 50.000) = 30.210.000.
    expect(await rawAccountSum(userId, bank)).toBe(m(30210000));
    // Baris pembayaran bunga-saja menunjuk ke transaksi EXPENSE yang hidup.
    const payRow = await db.debtPayment.findFirstOrThrow({ where: { id: last.payments.find((p) => p.principalAmount === m(0))!.id } });
    const txRow = await db.transaction.findFirstOrThrow({ where: { id: payRow.transactionId! } });
    expect(txRow.type).toBe("EXPENSE");

    // Dashboard 1 Jan – 31 Mar: hanya bunga yang menjadi pengeluaran; pokok dan pencairan bukan arus kas.
    const r = await dash("2026-03-31");
    expect(r.flow.expense).toBe(m(290000));
    expect(r.flow.income).toBe(m(0));
    expect(r.expenseByCategory).toHaveLength(1);
    expect(r.expenseByCategory[0]).toMatchObject({ name: expect.stringMatching(/bunga/i), amount: m(290000) });
    expect(r.expenseByCategory[0]!.categoryId).toBe(await sysCatId(userId, "INTEREST_EXPENSE"));
    expect(r.wealth.debtPayable).toBe(m(10500000));
    // Net worth = 30.210.000 − 10.500.000 = 19.710.000 = awal 20.000.000 − bunga 290.000.
    expect(r.wealth.netWorth).toBe(m(19710000));
    expect(r.wealth.totalAssets).toBe(m(30210000));
    expect(r.wealth.totalLiabilities).toBe(m(10500000));
    expect(r.netWorthHistory.at(-1)!.netWorth).toBe(m(19710000));

    // Hapus pembayaran bunga-saja: bunga turun jadi 240.000, cicilan 2 terbayar 620.000, net worth +50.000.
    await deleteDebtPayment(userId, debt.id, payRow.id);
    const after = await getDebt(userId, debt.id, { today: d("2026-03-25") });
    expect(after.installments[1]!.paidAmount).toBe(m(620000));
    expect(after.remaining).toBe(m(10500000));
    const r2 = await dash("2026-03-31");
    expect(r2.flow.expense).toBe(m(240000));
    expect(r2.wealth.netWorth).toBe(m(19760000));
    expect(await rawAccountSum(userId, bank)).toBe(m(30260000));
  });
});

// ---------------------------------------------------------------------------
// 4. Recurring MONTHLY tanggal 31: catch-up lintas Februari, berulang dan paralel
// ---------------------------------------------------------------------------

describe("E2E recurring tanggal 31", () => {
  async function setup(label: string, startDate: string, frequency = "MONTHLY") {
    const userId = await makeUser(label);
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "10000000", openingDate: "2020-01-01" })).id;
    const bills = await catId(userId, "Tagihan & Utilitas");
    const rule = await createRecurring(
      userId,
      createRecurringSchema.parse({
        type: "EXPENSE",
        accountId: bank,
        categoryId: bills,
        amount: "100000",
        description: "Iuran",
        frequency,
        startDate,
        backfill: true,
      }),
      { today: d(startDate) < "2026-01-31" ? d(startDate) : d("2026-01-30") },
    );
    return { userId, bank, rule };
  }
  const generated = (id: string) => db.transaction.findMany({ where: { recurringId: id }, orderBy: { transactionDate: "asc" } });

  it("31 Jan → 28 Feb → 31 Mar → 30 Apr; 3× berurutan + paralel tidak menggandakan", async () => {
    const { userId, bank, rule } = await setup("e2e-rec", "2026-01-31");
    expect(rule.nextRunDate).toBe("2026-01-31");
    expect(await generated(rule.id)).toHaveLength(0);

    const results = await Promise.all([
      runRecurringForUser(userId, { today: d("2026-04-30") }),
      runRecurringForUser(userId, { today: d("2026-04-30") }),
      runRecurringForUser(userId, { today: d("2026-04-30") }),
    ]);
    expect(results.reduce((n, r) => n + r.created, 0)).toBe(4);
    for (let i = 0; i < 3; i++) expect((await runRecurringForUser(userId, { today: d("2026-04-30") })).created).toBe(0);

    const txs = await generated(rule.id);
    expect(dateStrings(txs)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
    expect(txs.every((t) => t.source === "RECURRING" && t.deletedAt === null)).toBe(true);
    // Setiap transaksi punya tepat satu entry bertanggal sama dan bernilai −100.000.
    const entries = await db.transactionEntry.findMany({ where: { userId, transactionId: { in: txs.map((t) => t.id) } } });
    expect(entries).toHaveLength(4);
    expect(entries.every((e) => e.amount.toFixed(4) === m(-100000))).toBe(true);
    expect(await rawAccountSum(userId, bank)).toBe(m(9600000));
    expect((await getRecurring(userId, rule.id)).nextRunDate).toBe("2026-05-31");

    // 30 Mei belum jatuh tempo; 31 Mei membuat satu lagi.
    expect((await runRecurringForUser(userId, { today: d("2026-05-30") })).created).toBe(0);
    expect((await runRecurringForUser(userId, { today: d("2026-05-31") })).created).toBe(1);
    expect(await rawAccountSum(userId, bank)).toBe(m(9500000));
  });

  it("tahun kabisat: 31 Jan 2028 → 29 Feb 2028 → 31 Mar 2028", async () => {
    const userId = await makeUser("e2e-rec-leap");
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "10000000", openingDate: "2020-01-01" })).id;
    const bills = await catId(userId, "Tagihan & Utilitas");
    const rule = await createRecurring(
      userId,
      createRecurringSchema.parse({
        type: "EXPENSE", accountId: bank, categoryId: bills, amount: "100000", description: "Iuran",
        frequency: "MONTHLY", startDate: "2028-01-31", backfill: true,
      }),
      { today: d("2028-01-30") },
    );
    await Promise.all([
      runRecurringForUser(userId, { today: d("2028-03-31") }),
      runRecurringForUser(userId, { today: d("2028-03-31") }),
    ]);
    expect(dateStrings(await generated(rule.id))).toEqual(["2028-01-31", "2028-02-29", "2028-03-31"]);
  });

  it("YEARLY 29 Feb 2028 berjangkar: 28 Feb pada tahun biasa, kembali 29 Feb di 2032", async () => {
    const userId = await makeUser("e2e-rec-year");
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "10000000", openingDate: "2020-01-01" })).id;
    const bills = await catId(userId, "Tagihan & Utilitas");
    const rule = await createRecurring(
      userId,
      createRecurringSchema.parse({
        type: "EXPENSE", accountId: bank, categoryId: bills, amount: "100000", description: "Tahunan",
        frequency: "YEARLY", startDate: "2028-02-29", backfill: true,
      }),
      { today: d("2028-02-28") },
    );
    await runRecurringForUser(userId, { today: d("2032-02-29") });
    expect(dateStrings(await generated(rule.id))).toEqual(["2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"]);
  });
});

// ---------------------------------------------------------------------------
// 5. ensureUserJobs: job penuh sekali per hari
// ---------------------------------------------------------------------------

describe("E2E ensureUserJobs", () => {
  it("DEBT_DUE muncul walau tanpa recurring jatuh tempo; job penuh hanya sekali per hari", async () => {
    vi.resetModules();
    const { ensureUserJobs } = await import("@/server/jobs/daily");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-15T05:00:00Z")); // 12:00 WIB, 15 Jun 2026

    const userId = await makeUser("e2e-lazy");
    users.push(userId);
    await mkAccount(userId, "BCA", { opening: "1000000", openingDate: "2020-01-01" });
    const mkDebt = (name: string, due: string) =>
      createDebt(
        userId,
        createDebtSchema.parse({
          kind: "PAYABLE",
          counterparty: name,
          principal: "1000000",
          startDate: "2026-06-01",
          schedule: { type: "MANUAL", items: [{ dueDate: due, amount: "1000000" }] },
        }),
      );
    const dueNotes = () => db.notification.findMany({ where: { userId, type: "DEBT_DUE" }, orderBy: { dedupeKey: "asc" } });
    expect(await db.recurringTransaction.count({ where: { userId } })).toBe(0);

    const a = await mkDebt("A", "2026-06-17"); // 2 hari lagi
    await ensureUserJobs(userId);
    let notes = await dueNotes();
    expect(notes).toHaveLength(1);
    expect(notes[0]!.dedupeKey).toBe(`debt-due:${a.installments[0]!.id}`);

    // 16 menit kemudian (throttle lewat, hari sama): hanya pre-check recurring ⇒ utang B belum dinotifikasi.
    const b = await mkDebt("B", "2026-06-16");
    vi.setSystemTime(new Date("2026-06-15T05:16:00Z"));
    await ensureUserJobs(userId);
    expect(await dueNotes()).toHaveLength(1);

    // Dalam jendela throttle hari berikutnya pun tidak jalan lagi sebelum 15 menit… tetapi hari baru = kunci baru ⇒ job penuh.
    vi.setSystemTime(new Date("2026-06-16T05:00:00Z"));
    await ensureUserJobs(userId);
    notes = await dueNotes();
    expect(notes.map((n) => n.dedupeKey).sort()).toEqual(
      [`debt-due:${a.installments[0]!.id}`, `debt-due:${b.installments[0]!.id}`].sort(),
    );

    // Hari yang sama, setelah throttle: tidak ada tambahan (idempoten).
    vi.setSystemTime(new Date("2026-06-16T06:00:00Z"));
    await ensureUserJobs(userId);
    expect(await dueNotes()).toHaveLength(2);
  });
});
