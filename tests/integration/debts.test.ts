import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as debtIdRoute from "@/app/api/v1/debts/[id]/route";
import * as installmentsRoute from "@/app/api/v1/debts/[id]/installments/route";
import * as paymentIdRoute from "@/app/api/v1/debts/[id]/payments/[paymentId]/route";
import * as paymentsRoute from "@/app/api/v1/debts/[id]/payments/route";
import * as statusRoute from "@/app/api/v1/debts/[id]/status/route";
import * as debtsRoute from "@/app/api/v1/debts/route";
import { dashboardQuery } from "@/server/modules/dashboard/dashboard.schema";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";
import { createDebtSchema, debtPaymentSchema, replaceInstallmentsSchema, updateDebtSchema } from "@/server/modules/debts/debts.schema";
import {
  addDebtPayment,
  createDebt,
  deleteDebt,
  deleteDebtPayment,
  evaluateDebtDue,
  getDebt,
  getDebtBalances,
  listDebts,
  replaceInstallments,
  setDebtStatus,
  updateDebt,
} from "@/server/modules/debts/debts.service";
import { restoreTransaction, deleteTransaction } from "@/server/modules/transactions/transactions.service";
import { runUserJobs } from "@/server/jobs/daily";
import { createAccount, createToken, deleteAccount, req, type TestAccount } from "../support/auth-helpers";
import { catchError } from "../support/factories";
import { balance, call, d, db, liveTxCount, makeUser, mkAccount, removeUsers, sysCatId } from "../support/finance";

const users: string[] = [];
const accountsToDelete: string[] = [];
const m = (n: number) => n.toFixed(4);

afterAll(async () => {
  await removeUsers(users);
  for (const id of accountsToDelete) await deleteAccount(id);
  await db.$disconnect();
});

async function world(label = "debt") {
  const userId = await makeUser(label);
  users.push(userId);
  const bank = (await mkAccount(userId, "BCA", { opening: "10000000", openingDate: "2020-01-01" })).id;
  const wallet = (await mkAccount(userId, "Dompet", { type: "CASH", opening: "1000000", openingDate: "2020-01-01" })).id;
  const card = (await mkAccount(userId, "Kartu Kredit", { type: "CREDIT_CARD", opening: "0", openingDate: "2020-01-01" })).id;
  return { userId, bank, wallet, card };
}
type World = Awaited<ReturnType<typeof world>>;

const newDebt = (w: World, raw: Record<string, unknown> = {}) =>
  createDebt(
    w.userId,
    createDebtSchema.parse({ kind: "PAYABLE", counterparty: "KTA", principal: "5000000", startDate: "2026-03-05", ...raw }),
  );

const pay = (w: World, debtId: string, raw: Record<string, unknown>) =>
  addDebtPayment(w.userId, debtId, debtPaymentSchema.parse({ accountId: w.bank, paymentDate: "2026-03-10", ...raw }));

const dash = (userId: string, to = "2026-03-31") =>
  getDashboard(userId, dashboardQuery.parse({ period: "custom", from: "2026-03-01", to }));

const rootTxOf = async (paymentId: string) =>
  (await db.debtPayment.findUniqueOrThrow({ where: { id: paymentId }, include: { transaction: { include: { entries: true, children: { include: { entries: true } } } } } })).transaction!;

describe("pencairan dan kekayaan", () => {
  it("PAYABLE dengan pencairan: saldo +pokok, net worth tidak berubah, liabilitas naik", async () => {
    const w = await world();
    const before = await dash(w.userId);
    const debt = await newDebt(w, { disbursementAccountId: w.bank });
    expect(debt.hasDisbursement).toBe(true);
    expect(debt.remaining).toBe(m(5000000));
    expect(await balance(w.userId, w.bank)).toBe(m(15000000));

    const after = await dash(w.userId);
    expect(after.wealth.netWorth).toBe(before.wealth.netWorth);
    expect(after.wealth.totalAssets).toBe(m(16000000)); // 15jt bank + 1jt dompet
    expect(after.wealth.totalLiabilities).toBe(m(5000000));
    expect(after.wealth.debtPayable).toBe(m(5000000));
    expect(after.wealth.debtReceivable).toBe(m(0));
    // Pencairan bukan pemasukan.
    expect(after.flow.income).toBe(m(0));

    const tx = await db.transaction.findUniqueOrThrow({ where: { id: (await db.debt.findUniqueOrThrow({ where: { id: debt.id } })).disbursementTransactionId! }, include: { entries: true } });
    expect(tx.type).toBe("DEBT");
    expect(tx.entries).toHaveLength(1);
    expect(tx.entries[0]!.categoryId).toBeNull();
  });

  it("tanpa pencairan: saldo tetap, liabilitas naik, net worth turun sebesar pokok", async () => {
    const w = await world();
    const before = await dash(w.userId);
    await newDebt(w);
    expect(await balance(w.userId, w.bank)).toBe(m(10000000));
    const after = await dash(w.userId);
    expect(after.wealth.totalLiabilities).toBe(m(5000000));
    expect(Number(after.wealth.netWorth)).toBe(Number(before.wealth.netWorth) - 5000000);
  });

  it("RECEIVABLE dengan pencairan: saldo −pokok, aset (piutang) naik, net worth tetap", async () => {
    const w = await world();
    const before = await dash(w.userId);
    const debt = await newDebt(w, { kind: "RECEIVABLE", counterparty: "Budi", principal: "2000000", disbursementAccountId: w.bank });
    expect(await balance(w.userId, w.bank)).toBe(m(8000000));
    const after = await dash(w.userId);
    expect(after.wealth.netWorth).toBe(before.wealth.netWorth);
    expect(after.wealth.debtReceivable).toBe(m(2000000));
    expect(after.wealth.totalAssets).toBe(m(11000000)); // 8jt + 1jt + piutang 2jt
    expect(debt.kind).toBe("RECEIVABLE");
  });

  it("pencairan ke kartu kredit/paylater ditolak, begitu pula akun berbeda mata uang dan akun terarsip", async () => {
    const w = await world();
    const usd = (await mkAccount(w.userId, "USD", { currency: "USD", opening: "100", openingDate: "2020-01-01" })).id;
    const e1 = await catchError(() => newDebt(w, { disbursementAccountId: w.card }));
    expect(e1).toMatchObject({ code: "VALIDATION_ERROR" });
    const e2 = await catchError(() => newDebt(w, { disbursementAccountId: usd, currency: "IDR" }));
    expect(e2).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await db.debt.count({ where: { userId: w.userId } })).toBe(0);
    // Mata uang utang mengikuti akun pencairan bila tidak disebut.
    const ok = await newDebt(w, { disbursementAccountId: usd, principal: "50" });
    expect(ok.currency).toBe("USD");
  });
});

describe("pembayaran", () => {
  it("pokok + bunga: DEBT + anak EXPENSE INTEREST_EXPENSE; pengeluaran dashboard hanya bunga", async () => {
    const w = await world();
    const debt = await newDebt(w, { disbursementAccountId: w.bank });
    const result = await pay(w, debt.id, { principalAmount: "1000000", interestAmount: "100000" });
    expect(result.remaining).toBe(m(4000000));
    expect(result.status).toBe("ACTIVE");
    expect(result.progress).toBeCloseTo(0.2, 6);

    const root = await rootTxOf(result.payments[0]!.id);
    expect(root.type).toBe("DEBT");
    expect(root.idempotencyKey).toBe(`debtpay:${result.payments[0]!.id}`);
    expect(root.entries[0]!.amount.toFixed(4)).toBe(m(-1000000));
    expect(root.children).toHaveLength(1);
    const child = root.children[0]!;
    expect(child).toMatchObject({ type: "EXPENSE", parentId: root.id });
    expect(child.entries[0]!.amount.toFixed(4)).toBe(m(-100000));
    expect(child.entries[0]!.categoryId).toBe(await sysCatId(w.userId, "INTEREST_EXPENSE"));

    expect(await balance(w.userId, w.bank)).toBe(m(13900000));
    const r = await dash(w.userId);
    expect(r.flow.expense).toBe(m(100000));
    expect(r.flow.income).toBe(m(0));
    expect(r.wealth.debtPayable).toBe(m(4000000));
    expect(r.wealth.netWorth).toBe(m(10900000)); // 11jt awal − bunga 100rb (pokok hanya memindahkan utang ke kas)
  });

  it("hanya bunga: transaction_id menunjuk ke transaksi EXPENSE; sisa tidak berubah", async () => {
    const w = await world();
    const debt = await newDebt(w);
    const result = await pay(w, debt.id, { interestAmount: "50000" });
    expect(result.remaining).toBe(m(5000000));
    const payment = await db.debtPayment.findUniqueOrThrow({ where: { id: result.payments[0]!.id }, include: { transaction: { include: { entries: true } } } });
    expect(payment.transaction!.type).toBe("EXPENSE");
    expect(payment.transaction!.idempotencyKey).toBe(`debtpay:${payment.id}`);
    expect(payment.transaction!.entries[0]!.categoryId).toBe(await sysCatId(w.userId, "INTEREST_EXPENSE"));
    expect(payment.principalAmount.toFixed(4)).toBe(m(0));
    expect((await dash(w.userId)).flow.expense).toBe(m(50000));
  });

  it("RECEIVABLE: bunga dicatat sebagai INCOME INTEREST_INCOME, pokok bukan pemasukan", async () => {
    const w = await world();
    const debt = await newDebt(w, { kind: "RECEIVABLE", counterparty: "Budi", principal: "2000000", disbursementAccountId: w.bank });
    const result = await pay(w, debt.id, { principalAmount: "500000", interestAmount: "20000" });
    const root = await rootTxOf(result.payments[0]!.id);
    expect(root.entries[0]!.amount.toFixed(4)).toBe(m(500000));
    expect(root.children[0]).toMatchObject({ type: "INCOME" });
    expect(root.children[0]!.entries[0]!.amount.toFixed(4)).toBe(m(20000));
    expect(root.children[0]!.entries[0]!.categoryId).toBe(await sysCatId(w.userId, "INTEREST_INCOME"));
    expect(await balance(w.userId, w.bank)).toBe(m(8520000));
    const r = await dash(w.userId);
    expect(r.flow.income).toBe(m(20000));
    expect(r.flow.expense).toBe(m(0));
    expect(r.wealth.debtReceivable).toBe(m(1500000));
    expect(r.wealth.totalAssets).toBe(m(8520000 + 1000000 + 1500000));
  });

  it("pokok melebihi sisa ditolak tanpa menulis transaksi", async () => {
    const w = await world();
    const debt = await newDebt(w, { principal: "1000000" });
    const before = await liveTxCount(w.userId);
    const err = await catchError(() => pay(w, debt.id, { principalAmount: "1000001" }));
    expect(err).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await liveTxCount(w.userId)).toBe(before);
    expect(await db.debtPayment.count({ where: { debtId: debt.id } })).toBe(0);
  });

  it("lunas otomatis → PAID; pembayaran lagi ditolak; hapus pembayaran → ACTIVE, transaksi terhapus, restore ditolak", async () => {
    const w = await world();
    const debt = await newDebt(w, { principal: "1000000" });
    await pay(w, debt.id, { principalAmount: "400000", interestAmount: "10000" });
    const done = await pay(w, debt.id, { principalAmount: "600000", paymentDate: "2026-03-20" });
    expect(done.status).toBe("PAID");
    expect(done.remaining).toBe(m(0));
    expect(done.progress).toBe(1);
    expect(await catchError(() => pay(w, debt.id, { principalAmount: "1" }))).toMatchObject({ code: "CONFLICT" });

    const last = done.payments.find((p) => p.date === "2026-03-20")!;
    const first = done.payments.find((p) => p.date === "2026-03-10")!;
    const lastRoot = await rootTxOf(last.id);

    const reopened = await deleteDebtPayment(w.userId, debt.id, last.id);
    expect(reopened.status).toBe("ACTIVE");
    expect(reopened.remaining).toBe(m(600000));
    expect((await db.transaction.findUniqueOrThrow({ where: { id: lastRoot.id } })).deletedAt).not.toBeNull();
    expect(await db.debtPayment.count({ where: { id: last.id } })).toBe(0);
    expect(await catchError(() => restoreTransaction(w.userId, lastRoot.id))).toMatchObject({ code: "CONFLICT" });

    // Pembayaran dengan bunga: transaksi anak ikut terhapus dan tidak bisa dipulihkan sendiri.
    const firstRoot = await rootTxOf(first.id);
    await deleteDebtPayment(w.userId, debt.id, first.id);
    const child = await db.transaction.findUniqueOrThrow({ where: { id: firstRoot.children[0]!.id } });
    expect(child.deletedAt).not.toBeNull();
    expect(await catchError(() => restoreTransaction(w.userId, child.id))).toMatchObject({ code: "CONFLICT" });
    expect(await catchError(() => restoreTransaction(w.userId, firstRoot.id))).toMatchObject({ code: "CONFLICT" });
    expect((await getDebt(w.userId, debt.id)).remaining).toBe(m(1000000));
  });

  it("pembayaran hanya bunga tidak bisa dipulihkan dari modul transaksi setelah dihapus", async () => {
    const w = await world();
    const debt = await newDebt(w);
    const result = await pay(w, debt.id, { interestAmount: "25000" });
    const tx = await rootTxOf(result.payments[0]!.id);
    await deleteDebtPayment(w.userId, debt.id, result.payments[0]!.id);
    expect(await catchError(() => restoreTransaction(w.userId, tx.id))).toMatchObject({ code: "CONFLICT" });
  });

  it("transaksi pembayaran/pencairan/bunga tidak bisa diubah-hapus lewat modul transaksi", async () => {
    const w = await world();
    const debt = await newDebt(w, { disbursementAccountId: w.bank });
    const result = await pay(w, debt.id, { principalAmount: "100000", interestAmount: "5000" });
    const root = await rootTxOf(result.payments[0]!.id);
    expect(await catchError(() => deleteTransaction(w.userId, root.id))).toMatchObject({ code: "CONFLICT" });
    expect(await catchError(() => deleteTransaction(w.userId, root.children[0]!.id))).toMatchObject({ code: "CONFLICT" });
    const disb = (await db.debt.findUniqueOrThrow({ where: { id: debt.id } })).disbursementTransactionId!;
    expect(await catchError(() => deleteTransaction(w.userId, disb))).toMatchObject({ code: "CONFLICT" });
  });

  it("akun pembayaran harus aktif dan bermata uang sama; cicilan harus milik utang yang sama", async () => {
    const w = await world();
    const usd = (await mkAccount(w.userId, "USD", { currency: "USD", opening: "100", openingDate: "2020-01-01" })).id;
    const a = await newDebt(w, { schedule: { type: "FLAT", count: 2, firstDueDate: "2026-04-05" } });
    const b = await newDebt(w, { counterparty: "Lain", schedule: { type: "FLAT", count: 2, firstDueDate: "2026-04-05" } });
    expect(await catchError(() => pay(w, a.id, { accountId: usd, principalAmount: "10" }))).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await catchError(() => pay(w, a.id, { principalAmount: "10", installmentId: b.installments[0]!.id }))).toMatchObject({
      code: "VALIDATION_ERROR",
    });
    expect(await catchError(() => pay(w, a.id, { principalAmount: "10", paymentDate: "2026-03-01" }))).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("utang dihapusbukukan tidak menerima pembayaran dan dikeluarkan dari kekayaan; bisa dibuka kembali", async () => {
    const w = await world();
    const debt = await newDebt(w, { disbursementAccountId: w.bank });
    await pay(w, debt.id, { principalAmount: "1000000" });
    expect((await dash(w.userId)).wealth.debtPayable).toBe(m(4000000));

    const off = await setDebtStatus(w.userId, debt.id, { status: "WRITTEN_OFF" });
    expect(off.status).toBe("WRITTEN_OFF");
    expect(await catchError(() => pay(w, debt.id, { principalAmount: "1" }))).toMatchObject({ code: "CONFLICT" });
    const r = await dash(w.userId);
    expect(r.wealth.debtPayable).toBe(m(0));
    expect(r.wealth.totalLiabilities).toBe(m(0));
    // Seluruh riwayat ikut: tidak ada titik yang menyertakan utang ini.
    expect(r.netWorthHistory.every((p) => p.liabilities === m(0))).toBe(true);

    expect(await catchError(() => setDebtStatus(w.userId, debt.id, { status: "WRITTEN_OFF" }))).toMatchObject({ code: "CONFLICT" });
    const back = await setDebtStatus(w.userId, debt.id, { status: "ACTIVE" });
    expect(back.status).toBe("ACTIVE");
    expect((await dash(w.userId)).wealth.debtPayable).toBe(m(4000000));
  });
});

describe("jadwal & status cicilan", () => {
  it("FLAT dibuat dari pokok/bunga; status LUNAS/BELUM/TERLAMBAT mengikuti tanggal dan pembayaran", async () => {
    const w = await world();
    const debt = await newDebt(w, {
      principal: "1200000",
      interestRate: "12",
      startDate: "2026-01-10",
      schedule: { type: "FLAT", count: 3, firstDueDate: "2026-02-10" },
    });
    // 1.200.000/3 = 400.000 + bunga 1.200.000×12%/12 = 12.000 → 412.000
    expect(debt.installments.map((i) => i.amount)).toEqual([m(412000), m(412000), m(412000)]);
    expect(debt.installments.map((i) => i.dueDate)).toEqual(["2026-02-10", "2026-03-10", "2026-04-10"]);

    const status = async (today: string) => (await getDebt(w.userId, debt.id, { today: d(today) })).installments.map((i) => i.status);
    expect(await status("2026-02-10")).toEqual(["DUE", "DUE", "DUE"]); // jatuh tempo hari ini = belum terlambat
    expect(await status("2026-02-11")).toEqual(["OVERDUE", "DUE", "DUE"]);

    // Pembayaran sebagian: paidAmount tampil, status tetap terlambat.
    const [i1, i2] = debt.installments;
    await pay(w, debt.id, { paymentDate: "2026-02-10", principalAmount: "300000", interestAmount: "12000", installmentId: i1!.id });
    let view = await getDebt(w.userId, debt.id, { today: d("2026-02-11") });
    expect(view.installments[0]).toMatchObject({ paidAmount: m(312000), status: "OVERDUE" });
    await pay(w, debt.id, { paymentDate: "2026-02-12", principalAmount: "100000", installmentId: i1!.id });
    view = await getDebt(w.userId, debt.id, { today: d("2026-02-13") });
    expect(view.installments[0]).toMatchObject({ paidAmount: m(412000), status: "PAID" });
    expect(view.nextInstallment?.id).toBe(i2!.id);
    expect(view.payments.find((p) => p.installmentSequence === 1)).toBeTruthy();
    expect(view.paidInterest).toBe(m(12000));
  });

  it("ganti jadwal (MANUAL) selama belum ada pembayaran tertaut; ditolak setelahnya", async () => {
    const w = await world();
    const debt = await newDebt(w, { schedule: { type: "FLAT", count: 2, firstDueDate: "2026-04-05" } });
    const manual = await replaceInstallments(
      w.userId,
      debt.id,
      replaceInstallmentsSchema.parse({
        type: "MANUAL",
        items: [
          { dueDate: "2026-06-05", amount: "2000000" },
          { dueDate: "2026-04-05", amount: "3000000" },
        ],
      }),
    );
    expect(manual.installments.map((i) => [i.sequence, i.dueDate, i.amount])).toEqual([
      [1, "2026-04-05", m(3000000)],
      [2, "2026-06-05", m(2000000)],
    ]);
    expect(
      await catchError(() => replaceInstallments(w.userId, debt.id, replaceInstallmentsSchema.parse({ type: "MANUAL", items: [{ dueDate: "2026-01-01", amount: "1" }] }))),
    ).toMatchObject({ code: "VALIDATION_ERROR" });

    await pay(w, debt.id, { principalAmount: "1000000", installmentId: manual.installments[0]!.id });
    expect(
      await catchError(() => replaceInstallments(w.userId, debt.id, replaceInstallmentsSchema.parse({ type: "FLAT", count: 5, firstDueDate: "2026-05-01" }))),
    ).toMatchObject({ code: "CONFLICT" });
  });
});

describe("notifikasi DEBT_DUE", () => {
  it("dibuat sekali per cicilan (dedupe), terpisah untuk jatuh tempo dan terlambat; tidak untuk yang lunas", async () => {
    const w = await world();
    const debt = await newDebt(w, {
      principal: "900000",
      startDate: "2026-01-10",
      schedule: { type: "FLAT", count: 3, firstDueDate: "2026-02-10" },
    });
    const [i1, i2] = debt.installments;
    const count = (type: "DEBT_DUE" = "DEBT_DUE") => db.notification.count({ where: { userId: w.userId, type } });
    const keys = async () => (await db.notification.findMany({ where: { userId: w.userId }, select: { dedupeKey: true } })).map((n) => n.dedupeKey).sort();

    expect(await evaluateDebtDue(w.userId, { today: d("2026-02-01") })).toBe(0); // masih jauh
    expect(await evaluateDebtDue(w.userId, { today: d("2026-02-08") })).toBe(1); // 2 hari lagi
    expect(await evaluateDebtDue(w.userId, { today: d("2026-02-08") })).toBe(0);
    expect(await evaluateDebtDue(w.userId, { today: d("2026-02-09") })).toBe(0); // kunci sama
    expect(await keys()).toEqual([`debt-due:${i1!.id}`]);

    expect(await evaluateDebtDue(w.userId, { today: d("2026-02-11") })).toBe(1); // terlambat: kunci baru
    expect(await evaluateDebtDue(w.userId, { today: d("2026-02-12") })).toBe(0);
    expect(await keys()).toEqual([`debt-due:${i1!.id}`, `debt-overdue:${i1!.id}`].sort());

    await pay(w, debt.id, { paymentDate: "2026-02-12", principalAmount: "300000", installmentId: i1!.id });
    expect(await evaluateDebtDue(w.userId, { today: d("2026-03-09") })).toBe(1); // hanya cicilan 2
    expect(await keys()).toContain(`debt-due:${i2!.id}`);
    expect(await count()).toBe(3);

    const notif = await db.notification.findFirstOrThrow({ where: { userId: w.userId, dedupeKey: `debt-due:${i2!.id}` } });
    expect((notif.data as { href: string }).href).toBe(`/debts/${debt.id}`);
  });

  it("tanpa jadwal memakai jatuh tempo utang (debt-due:<debtId>); piutang dan job harian ikut", async () => {
    const w = await world();
    const owed = await newDebt(w, { kind: "RECEIVABLE", counterparty: "Budi", principal: "100000", startDate: "2026-02-01", dueDate: "2026-02-20" });
    expect(await evaluateDebtDue(w.userId, { today: d("2026-02-18") })).toBe(1);
    const n = await db.notification.findFirstOrThrow({ where: { userId: w.userId } });
    expect(n.dedupeKey).toBe(`debt-due:${owed.id}`);
    expect(n.type).toBe("DEBT_DUE");

    // Utang yang sudah lunas tidak memicu notifikasi.
    const w2 = await world("debt-paid");
    const paid = await newDebt(w2, { principal: "100000", startDate: "2026-02-01", dueDate: "2026-02-20" });
    await pay(w2, paid.id, { paymentDate: "2026-02-02", principalAmount: "100000" });
    expect(await evaluateDebtDue(w2.userId, { today: d("2026-02-19") })).toBe(0);

    // runUserJobs memanggil evaluasi jatuh tempo.
    const w3 = await world("debt-job");
    await newDebt(w3, { principal: "100000", startDate: "2026-02-01", dueDate: "2026-02-20" });
    await runUserJobs(w3.userId, { today: d("2026-02-19") });
    expect(await db.notification.count({ where: { userId: w3.userId, type: "DEBT_DUE" } })).toBe(1);
  });
});

describe("ubah dan hapus utang", () => {
  it("hapus utang tanpa pembayaran: pencairan ikut terhapus, saldo kembali; cicilan terhapus", async () => {
    const w = await world();
    const debt = await newDebt(w, { disbursementAccountId: w.bank, schedule: { type: "FLAT", count: 2, firstDueDate: "2026-04-05" } });
    expect(await balance(w.userId, w.bank)).toBe(m(15000000));
    await deleteDebt(w.userId, debt.id);
    expect(await balance(w.userId, w.bank)).toBe(m(10000000));
    expect(await db.debt.count({ where: { id: debt.id } })).toBe(0);
    expect(await db.debtInstallment.count({ where: { debtId: debt.id } })).toBe(0);
  });

  it("hapus utang yang sudah punya pembayaran ditolak", async () => {
    const w = await world();
    const debt = await newDebt(w, { disbursementAccountId: w.bank });
    await pay(w, debt.id, { principalAmount: "100000" });
    expect(await catchError(() => deleteDebt(w.userId, debt.id))).toMatchObject({ code: "CONFLICT" });
    expect(await db.debt.count({ where: { id: debt.id } })).toBe(1);
    // Setelah pembayarannya dihapus, utang boleh dihapus.
    const view = await getDebt(w.userId, debt.id);
    await deleteDebtPayment(w.userId, debt.id, view.payments[0]!.id);
    await deleteDebt(w.userId, debt.id);
    expect(await db.debt.count({ where: { id: debt.id } })).toBe(0);
  });

  it("pokok/tanggal/akun bisa diubah sebelum ada pembayaran (pencairan ditulis ulang); terkunci sesudahnya", async () => {
    const w = await world();
    const debt = await newDebt(w, { disbursementAccountId: w.bank });
    const edited = await updateDebt(
      w.userId,
      debt.id,
      updateDebtSchema.parse({ principal: "3000000", startDate: "2026-03-01", disbursementAccountId: w.wallet, counterparty: "KTA Baru", interestRate: "10" }),
    );
    expect(edited).toMatchObject({ principal: m(3000000), startDate: "2026-03-01", accountId: w.wallet, counterparty: "KTA Baru", interestRate: "10.0000" });
    expect(await balance(w.userId, w.bank)).toBe(m(10000000));
    expect(await balance(w.userId, w.wallet)).toBe(m(4000000));
    // Satu transaksi pencairan saja (ditulis ulang, bukan ditambah).
    expect(await db.transaction.count({ where: { userId: w.userId, type: "DEBT", deletedAt: null } })).toBe(1);

    // Hilangkan pencairan.
    const none = await updateDebt(w.userId, debt.id, updateDebtSchema.parse({ disbursementAccountId: null }));
    expect(none.hasDisbursement).toBe(false);
    expect(await balance(w.userId, w.wallet)).toBe(m(1000000));
    // Pasang lagi.
    await updateDebt(w.userId, debt.id, updateDebtSchema.parse({ disbursementAccountId: w.bank }));
    expect(await balance(w.userId, w.bank)).toBe(m(13000000));

    await pay(w, debt.id, { principalAmount: "100000", paymentDate: "2026-03-10" });
    expect(await catchError(() => updateDebt(w.userId, debt.id, updateDebtSchema.parse({ principal: "9000000" })))).toMatchObject({ code: "CONFLICT" });
    expect(await catchError(() => updateDebt(w.userId, debt.id, updateDebtSchema.parse({ startDate: "2026-03-02" })))).toMatchObject({ code: "CONFLICT" });
    // Nama, catatan, bunga, dan jatuh tempo tetap bebas.
    const free = await updateDebt(w.userId, debt.id, updateDebtSchema.parse({ description: "Catatan", dueDate: "2026-12-01", interestRate: "11.5" }));
    expect(free).toMatchObject({ description: "Catatan", dueDate: "2026-12-01", interestRate: "11.5000" });
  });

  it("listDebts: aktif dulu, lalu lunas, lalu dihapusbukukan", async () => {
    const w = await world();
    const a = await newDebt(w, { counterparty: "A", principal: "100" });
    const b = await newDebt(w, { counterparty: "B", principal: "100" });
    const c = await newDebt(w, { counterparty: "C", principal: "100" });
    await pay(w, a.id, { principalAmount: "100" });
    await setDebtStatus(w.userId, b.id, { status: "WRITTEN_OFF" });
    const list = await listDebts(w.userId);
    expect(list.map((x) => [x.counterparty, x.status])).toEqual([
      ["C", "ACTIVE"],
      ["A", "PAID"],
      ["B", "WRITTEN_OFF"],
    ]);
    expect(c.status).toBe("ACTIVE");
  });
});

describe("saldo utang per tanggal", () => {
  it("getDebtBalances: 0 sebelum startDate, pokok sejak startDate, berkurang sesuai tanggal pembayaran", async () => {
    const w = await world();
    const debt = await newDebt(w, { startDate: "2026-03-05" });
    await pay(w, debt.id, { paymentDate: "2026-03-10", principalAmount: "1000000" });
    const { balances } = await getDebtBalances(w.userId, [d("2026-03-04"), d("2026-03-05"), d("2026-03-09"), d("2026-03-10")]);
    expect(balances.get(d("2026-03-04"))!.payable.toString()).toBe("0");
    expect(balances.get(d("2026-03-05"))!.payable.toString()).toBe("5000000");
    expect(balances.get(d("2026-03-09"))!.payable.toString()).toBe("5000000");
    expect(balances.get(d("2026-03-10"))!.payable.toString()).toBe("4000000");
  });
});

describe("API debts", () => {
  let A: TestAccount;
  let B: TestAccount;
  let readToken = "";
  beforeAll(async () => {
    A = await createAccount("debt-api-a");
    B = await createAccount("debt-api-b");
    accountsToDelete.push(A.userId, B.userId);
    readToken = (await createToken(A.cookie, { scopes: ["planning:read"] })).token;
    expect(readToken).not.toBe("");
  });

  it("alur lengkap dengan sesi dan isolasi antar user", async () => {
    const bank = (await mkAccount(A.userId, "BCA", { opening: "5000000", openingDate: "2020-01-01" })).id;
    const post = await call(debtsRoute.POST, "/api/v1/debts", {
      method: "POST",
      cookie: A.cookie,
      body: {
        kind: "PAYABLE",
        counterparty: "Bank X",
        principal: "1200000",
        interestRate: "12",
        startDate: "2026-03-05",
        disbursementAccountId: bank,
        schedule: { type: "FLAT", count: 3, firstDueDate: "2026-04-05" },
      },
    });
    expect(post.status).toBe(201);
    const id = post.data.id as string;
    expect(post.data.installments).toHaveLength(3);

    const payRes = await call(paymentsRoute.POST, `/api/v1/debts/${id}/payments`, {
      method: "POST",
      cookie: A.cookie,
      id,
      body: { accountId: bank, paymentDate: "2026-04-05", principalAmount: "400000", interestAmount: "12000", installmentId: post.data.installments[0].id },
    });
    expect(payRes.status).toBe(201);
    expect(payRes.data.remaining).toBe(m(800000));
    const paymentId = payRes.data.payments[0].id as string;

    const bad = await call(paymentsRoute.POST, `/api/v1/debts/${id}/payments`, {
      method: "POST",
      cookie: A.cookie,
      id,
      body: { accountId: bank, principalAmount: "0", interestAmount: "0" },
    });
    expect(bad.status).toBe(422);
    const over = await call(paymentsRoute.POST, `/api/v1/debts/${id}/payments`, {
      method: "POST",
      cookie: A.cookie,
      id,
      body: { accountId: bank, principalAmount: "99999999" },
    });
    expect(over.status).toBe(422);

    const patch = await call(debtIdRoute.PATCH, `/api/v1/debts/${id}`, { method: "PATCH", cookie: A.cookie, id, body: { description: "Catatan" } });
    expect(patch.data.description).toBe("Catatan");
    expect((await call(installmentsRoute.PUT, `/api/v1/debts/${id}/installments`, { method: "PUT", cookie: A.cookie, id, body: { type: "FLAT", count: 2, firstDueDate: "2026-05-01" } })).status).toBe(409);
    expect((await call(statusRoute.PATCH, `/api/v1/debts/${id}/status`, { method: "PATCH", cookie: A.cookie, id, body: { status: "PAID" } })).status).toBe(422);
    expect((await call(debtIdRoute.DELETE, `/api/v1/debts/${id}`, { method: "DELETE", cookie: A.cookie, id })).status).toBe(409);

    // Isolasi: user B tidak bisa melihat/mengubah/membayar/menghapus.
    expect((await call(debtIdRoute.GET, `/api/v1/debts/${id}`, { cookie: B.cookie, id })).status).toBe(404);
    expect((await call(debtIdRoute.PATCH, `/api/v1/debts/${id}`, { method: "PATCH", cookie: B.cookie, id, body: { description: "x" } })).status).toBe(404);
    expect((await call(debtIdRoute.DELETE, `/api/v1/debts/${id}`, { method: "DELETE", cookie: B.cookie, id })).status).toBe(404);
    expect((await call(statusRoute.PATCH, `/api/v1/debts/${id}/status`, { method: "PATCH", cookie: B.cookie, id, body: { status: "WRITTEN_OFF" } })).status).toBe(404);
    expect((await call(paymentsRoute.POST, `/api/v1/debts/${id}/payments`, { method: "POST", cookie: B.cookie, id, body: { accountId: bank, principalAmount: "1" } })).status).toBe(404);
    expect((await call(debtsRoute.GET, "/api/v1/debts", { cookie: B.cookie })).data.items).toEqual([]);
    const bAcc = (await mkAccount(B.userId, "BCA B", { opening: "100", openingDate: "2020-01-01" })).id;
    // Akun milik user lain tidak bisa dipakai membayar utang sendiri maupun mencairkan.
    const own = await call(debtsRoute.POST, "/api/v1/debts", { method: "POST", cookie: B.cookie, body: { kind: "PAYABLE", counterparty: "B", principal: "100", startDate: "2026-03-01" } });
    expect((await call(paymentsRoute.POST, `/api/v1/debts/${own.data.id}/payments`, { method: "POST", cookie: B.cookie, id: own.data.id, body: { accountId: bank, principalAmount: "1" } })).status).toBe(404);
    expect((await call(debtsRoute.POST, "/api/v1/debts", { method: "POST", cookie: B.cookie, body: { kind: "PAYABLE", counterparty: "B2", principal: "100", disbursementAccountId: bank } })).status).toBe(404);
    expect(bAcc).toBeTruthy();

    const delParams = { params: Promise.resolve({ id, paymentId }) };
    const path = `/api/v1/debts/${id}/payments/${paymentId}`;
    expect((await paymentIdRoute.DELETE(req(path, { method: "DELETE", cookie: B.cookie }), delParams)).status).toBe(404);
    const del = await paymentIdRoute.DELETE(req(path, { method: "DELETE", cookie: A.cookie }), delParams);
    expect(del.status).toBe(200);
    expect(((await del.json()) as { data: { remaining: string } }).data.remaining).toBe(m(1200000));

    expect((await call(debtIdRoute.DELETE, `/api/v1/debts/${id}`, { method: "DELETE", cookie: A.cookie, id })).status).toBe(204);
    expect((await call(debtIdRoute.GET, `/api/v1/debts/${id}`, { cookie: A.cookie, id })).status).toBe(404);
  });

  it("validasi body: bunga di luar 0–100, pokok bukan string", async () => {
    const base = { kind: "PAYABLE", counterparty: "X", principal: "1000" };
    expect((await call(debtsRoute.POST, "/api/v1/debts", { method: "POST", cookie: A.cookie, body: { ...base, interestRate: "101" } })).status).toBe(422);
    expect((await call(debtsRoute.POST, "/api/v1/debts", { method: "POST", cookie: A.cookie, body: { ...base, interestRate: "abc" } })).status).toBe(422);
    expect((await call(debtsRoute.POST, "/api/v1/debts", { method: "POST", cookie: A.cookie, body: { ...base, principal: 1000 } })).status).toBe(422);
  });

  it("token planning:read: GET 200, mutasi ditolak, tanpa auth 401", async () => {
    const list = await call(debtsRoute.GET, "/api/v1/debts", { bearer: readToken });
    expect(list.status).toBe(200);
    expect(Array.isArray(list.data.items)).toBe(true);
    const created = await newDebtFor(A.userId);
    expect((await call(debtIdRoute.GET, `/api/v1/debts/${created}`, { bearer: readToken, id: created })).status).toBe(200);
    expect((await call(debtsRoute.POST, "/api/v1/debts", { method: "POST", bearer: readToken, body: { kind: "PAYABLE", counterparty: "X", principal: "1" } })).status).toBe(401);
    expect((await call(debtIdRoute.DELETE, `/api/v1/debts/${created}`, { method: "DELETE", bearer: readToken, id: created })).status).toBe(401);
    expect((await call(debtsRoute.GET, "/api/v1/debts")).status).toBe(401);
    const noScope = (await createToken(A.cookie, { scopes: ["transactions:read"] })).token;
    expect((await call(debtsRoute.GET, "/api/v1/debts", { bearer: noScope })).status).toBe(403);
  });
});

async function newDebtFor(userId: string): Promise<string> {
  return (await createDebt(userId, createDebtSchema.parse({ kind: "RECEIVABLE", counterparty: "Token", principal: "1000" }))).id;
}
