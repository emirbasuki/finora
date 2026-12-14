import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as analyticsRoute from "@/app/api/v1/analytics/route";
import * as netWorthRoute from "@/app/api/v1/analytics/net-worth/route";
import type { DateOnly, YearMonth } from "@/lib/dates";
import { createAccountSchema } from "@/server/modules/accounts/accounts.schema";
import { createAccount as createAccountSvc } from "@/server/modules/accounts/accounts.service";
import {
  getAnalytics,
  getAnalyticsBundle,
  getCategoryMonthly,
  getMonthlySeries,
  getNetWorthHistory,
} from "@/server/modules/analytics/analytics.service";
import { dashboardQuery } from "@/server/modules/dashboard/dashboard.schema";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";
import { createDebtSchema, debtPaymentSchema } from "@/server/modules/debts/debts.schema";
import { addDebtPayment, createDebt } from "@/server/modules/debts/debts.service";
import { createGoalSchema } from "@/server/modules/goals/goals.schema";
import { createGoal } from "@/server/modules/goals/goals.service";
import { getAnalyticsWithInsights } from "@/server/modules/insights/insights.service";
import { createInvestmentSchema, investmentTxSchema, priceSchema } from "@/server/modules/investments/investments.schema";
import { addInvestmentTransaction, createInvestment, upsertAssetPrice } from "@/server/modules/investments/investments.service";
import { createAccount, createToken, deleteAccount, type TestAccount } from "../support/auth-helpers";
import { call, catId, db, makeUser, mkAccount, mkTx, removeUsers } from "../support/finance";

const NOW = "2026-12-14" as DateOnly;
const ym = (v: string) => v as YearMonth;
const users: string[] = [];
const accountsToDelete: string[] = [];
const FX_CCY = "XTS";
const FX_RATE = 10;

const FX_CLEANUP = () => db.fxRate.deleteMany({ where: { baseCurrency: { in: [FX_CCY, "XTX"] } } });
beforeAll(FX_CLEANUP);
afterAll(async () => {
  await FX_CLEANUP();
  await removeUsers(users);
  for (const id of accountsToDelete) await deleteAccount(id);
  await db.$disconnect();
});

const m = (n: number) => n.toFixed(4);
const r6 = (n: number) => n.toFixed(6);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// ---------------------------------------------------------------------------
// Skenario: 14 bulan data, refund, transfer + biaya, penyesuaian, akun XTS, utang/piutang, investasi.
// Perhitungan manual dari ledger polos (angka bulat), independen dari service.
// ---------------------------------------------------------------------------
type Row = { acc: string; date: string; amount: number; kind: "INCOME" | "EXPENSE" | "OTHER"; root?: string };
const S: { userId: string; ledger: Row[]; liquid: Record<string, boolean>; ids: Record<string, string> } = {
  userId: "",
  ledger: [],
  liquid: {},
  ids: {},
};
const fx = (acc: string) => (acc === "XTS" ? FX_RATE : 1);

const balanceAt = (acc: string, date: string) => sum(S.ledger.filter((r) => r.acc === acc && r.date <= date).map((r) => r.amount));
const incomeIn = (from: string, to: string) =>
  sum(S.ledger.filter((r) => r.kind === "INCOME" && r.date >= from && r.date <= to).map((r) => r.amount * fx(r.acc)));
const expenseIn = (from: string, to: string) =>
  -sum(S.ledger.filter((r) => r.kind === "EXPENSE" && r.date >= from && r.date <= to).map((r) => r.amount * fx(r.acc)));
const rootIn = (kind: "INCOME" | "EXPENSE", root: string, from: string, to: string) => {
  const v = sum(S.ledger.filter((r) => r.kind === kind && r.root === root && r.date >= from && r.date <= to).map((r) => r.amount * fx(r.acc)));
  return kind === "INCOME" ? v : -v;
};

const PAYABLE = {
  principal: 5_000_000,
  start: "2026-08-01",
  payments: [
    ["2026-10-10", 1_000_000],
    ["2026-12-02", 500_000],
  ] as [string, number][],
};
const RECEIVABLE = { principal: 2_000_000, start: "2026-09-01", payments: [["2026-11-10", 500_000]] as [string, number][] };
const remaining = (d: typeof PAYABLE, date: string) =>
  date < d.start ? 0 : d.principal - sum(d.payments.filter(([pd]) => pd <= date).map(([, a]) => a));
const portfolioAt = (date: string) => (date < "2026-02-10" ? 0 : 100 * (date >= "2026-11-30" ? 10_000 : 9_000));

function wealthAt(date: string) {
  let assets = remaining(RECEIVABLE, date) + portfolioAt(date);
  let liabilities = remaining(PAYABLE, date);
  let liquid = 0;
  let investment = portfolioAt(date);
  for (const acc of Object.keys(S.ids)) {
    const v = balanceAt(acc, date) * fx(acc);
    if (v > 0) assets += v;
    if (v < 0) liabilities += -v;
    if (S.liquid[acc]) liquid += v;
    if (acc === "RDN") investment += v;
  }
  return { assets, liabilities, nw: assets - liabilities, liquid, investment };
}

const MONTHS = [
  "2025-11",
  "2025-12",
  "2026-01",
  "2026-02",
  "2026-03",
  "2026-04",
  "2026-05",
  "2026-06",
  "2026-07",
  "2026-08",
  "2026-09",
  "2026-10",
  "2026-11",
];

beforeAll(async () => {
  const userId = await makeUser("ana");
  users.push(userId);
  S.userId = userId;
  await db.fxRate.create({
    data: { userId, baseCurrency: FX_CCY, quoteCurrency: "IDR", rate: String(FX_RATE), asOfDate: new Date("2025-01-01T00:00:00Z") },
  });

  const mk = async (key: string, name: string, type: "BANK" | "SAVINGS" | "INVESTMENT", opening: string, currency?: string) => {
    const acc = await createAccountSvc(
      userId,
      createAccountSchema.parse({ name, type, currency, openingBalance: opening, openingDate: "2025-10-01" }),
    );
    S.ids[key] = acc.id;
    S.liquid[key] = acc.isLiquid;
    S.ledger.push({ acc: key, date: "2025-10-01", amount: Number(opening), kind: "OTHER" });
  };
  await mk("BCA", "BCA", "BANK", "20000000");
  await mk("Tabungan", "Tabungan", "SAVINGS", "0");
  await mk("RDN", "RDN", "INVESTMENT", "5000000");
  await mk("XTS", "Dompet XTS", "BANK", "100", FX_CCY);

  const cat = {
    gaji: await catId(userId, "Gaji"),
    makan: await catId(userId, "Makan di Luar", "Makanan & Minuman"),
    bensin: await catId(userId, "Bensin", "Transportasi"),
    belanja: await catId(userId, "Belanja"),
    hiburan: await catId(userId, "Hiburan"),
  };
  const income = async (acc: string, categoryId: string, amount: number, date: string, root = "Gaji") => {
    await mkTx(userId, { type: "INCOME", accountId: S.ids[acc], categoryId, amount: String(amount), date });
    S.ledger.push({ acc, date, amount, kind: "INCOME", root });
  };
  const expense = async (acc: string, categoryId: string, amount: number, date: string, root: string, refund = false) => {
    await mkTx(userId, { type: "EXPENSE", accountId: S.ids[acc], categoryId, amount: String(amount), date, isRefund: refund });
    S.ledger.push({ acc, date, amount: refund ? amount : -amount, kind: "EXPENSE", root });
  };

  for (const mo of MONTHS) {
    await income("BCA", cat.gaji, 10_000_000, `${mo}-05`);
    await expense("BCA", cat.makan, mo === "2026-11" ? 6_000_000 : 3_000_000, `${mo}-10`, "Makanan & Minuman");
    await expense("BCA", cat.bensin, 1_000_000, `${mo}-15`, "Transportasi");
  }
  // Oktober 2026: belanja + refund, transfer dengan biaya, penyesuaian, pengeluaran tepat di akhir bulan (titik riwayat)
  await expense("BCA", cat.belanja, 500_000, "2026-10-12", "Belanja");
  await expense("BCA", cat.belanja, 100_000, "2026-10-13", "Belanja", true);
  await mkTx(userId, { type: "TRANSFER", fromAccountId: S.ids.BCA, toAccountId: S.ids.Tabungan, amount: "2000000", fee: "2500", date: "2026-10-20" });
  S.ledger.push({ acc: "BCA", date: "2026-10-20", amount: -2_000_000, kind: "OTHER" });
  S.ledger.push({ acc: "Tabungan", date: "2026-10-20", amount: 2_000_000, kind: "OTHER" });
  S.ledger.push({ acc: "BCA", date: "2026-10-20", amount: -2_500, kind: "EXPENSE", root: "Biaya Admin & Bank" });
  await mkTx(userId, { type: "ADJUSTMENT", accountId: S.ids.BCA, amount: "50000", date: "2026-10-21" });
  S.ledger.push({ acc: "BCA", date: "2026-10-21", amount: 50_000, kind: "OTHER" });
  await expense("BCA", cat.hiburan, 200_000, "2026-10-31", "Hiburan");
  // November: pemasukan di akun XTS (kurs 10)
  await income("XTS", cat.gaji, 50, "2026-11-20");
  // Desember (berjalan, hari ini 14 Des)
  await income("BCA", cat.gaji, 10_000_000, "2026-12-05");
  await expense("BCA", cat.makan, 3_000_000, "2026-12-10", "Makanan & Minuman");
  await expense("BCA", cat.hiburan, 500_000, "2026-12-12", "Hiburan");

  // Utang (PAYABLE) dan piutang (RECEIVABLE) tanpa pencairan; pembayaran dari/ke BCA
  const kta = await createDebt(
    userId,
    createDebtSchema.parse({ kind: "PAYABLE", counterparty: "KTA", principal: "5000000", startDate: PAYABLE.start }),
  );
  await addDebtPayment(
    userId,
    kta.id,
    debtPaymentSchema.parse({ accountId: S.ids.BCA, paymentDate: "2026-10-10", principalAmount: "1000000", interestAmount: "100000" }),
  );
  S.ledger.push({ acc: "BCA", date: "2026-10-10", amount: -1_000_000, kind: "OTHER" });
  S.ledger.push({ acc: "BCA", date: "2026-10-10", amount: -100_000, kind: "EXPENSE", root: "Bunga Utang" });
  await addDebtPayment(userId, kta.id, debtPaymentSchema.parse({ accountId: S.ids.BCA, paymentDate: "2026-12-02", principalAmount: "500000" }));
  S.ledger.push({ acc: "BCA", date: "2026-12-02", amount: -500_000, kind: "OTHER" });
  const piutang = await createDebt(
    userId,
    createDebtSchema.parse({ kind: "RECEIVABLE", counterparty: "Budi", principal: "2000000", startDate: RECEIVABLE.start }),
  );
  await addDebtPayment(
    userId,
    piutang.id,
    debtPaymentSchema.parse({ accountId: S.ids.BCA, paymentDate: "2026-11-10", principalAmount: "500000", interestAmount: "50000" }),
  );
  S.ledger.push({ acc: "BCA", date: "2026-11-10", amount: 500_000, kind: "OTHER" });
  S.ledger.push({ acc: "BCA", date: "2026-11-10", amount: 50_000, kind: "INCOME", root: "Bunga Piutang" });

  // Investasi: BUY 100 @ 9.000 dari RDN, harga pasar 10.000 sejak 30 Nov
  const bbca = await createInvestment(
    userId,
    createInvestmentSchema.parse({ accountId: S.ids.RDN, assetClass: "ID_STOCK", symbol: "bbca", name: "BBCA" }),
  );
  await addInvestmentTransaction(userId, bbca.id, investmentTxSchema.parse({ type: "BUY", date: "2026-02-10", quantity: "100", price: "9000" }));
  S.ledger.push({ acc: "RDN", date: "2026-02-10", amount: -900_000, kind: "OTHER" });
  await upsertAssetPrice(userId, bbca.id, priceSchema.parse({ date: "2026-11-30", price: "10000" }));
});

describe("getAnalytics bulan berjalan (Des 2026, hari ini 14 Des)", () => {
  it("angka kunci cocok dengan hitungan tangan (sanity)", () => {
    expect(incomeIn("2026-09-01", "2026-11-30")).toBe(30_050_500); // 3 x 10jt + 500 (XTS) + 50.000 (bunga piutang)
    expect(expenseIn("2026-09-01", "2026-11-30")).toBe(15_702_500); // 4jt + 4.702.500 + 7jt
    expect(rootIn("EXPENSE", "Belanja", "2026-10-01", "2026-10-31")).toBe(400_000); // refund mengurangi
  });

  it("metadata dan jendela", async () => {
    const a = await getAnalytics(S.userId, { now: NOW });
    expect(a.month).toBe("2026-12");
    expect(a.running).toBe(true);
    expect(a.asOf).toBe("2026-12-14");
    expect(a.baseCurrency).toBe("IDR");
    expect(a.hasData).toBe(true);
    expect(a.window).toEqual({
      months: ["2026-09", "2026-10", "2026-11"],
      start: "2026-09-01",
      end: "2026-11-30",
      n: 3,
      lastFullMonth: "2026-11",
    });
    expect(a.emergencyFundTargetMonths).toBe(6);
    expect(a.missingRates).toEqual([]);
  });

  it("lima metrik: nilai, status, rumus, input", async () => {
    const a = await getAnalytics(S.userId, { now: NOW });
    expect(a.health.map((h) => h.key)).toEqual(["savingRate", "emergencyFund", "debtToAsset", "debtService", "investmentShare"]);
    const inc = incomeIn("2026-09-01", "2026-11-30");
    const exp = expenseIn("2026-09-01", "2026-11-30");
    const w = wealthAt("2026-12-14");

    const sr = a.health[0]!;
    expect(sr.value).toBe(r6((inc - exp) / inc));
    expect(sr.status).toBe("good");
    expect(sr.inputs[0]).toEqual({ label: "Pemasukan", value: m(inc), kind: "money" });
    expect(sr.formula).toBeTruthy();

    const ef = a.health[1]!;
    expect(ef.value).toBe((w.liquid / (exp / 3)).toFixed(2));
    expect(ef.unit).toBe("months");
    expect(ef.inputs.find((i) => i.label === "Saldo akun likuid")!.value).toBe(m(w.liquid));

    const dta = a.health[2]!;
    expect(dta.value).toBe(r6(w.liabilities / w.assets));
    expect(w.liabilities).toBe(3_500_000);

    const ds = a.health[3]!;
    expect(ds.value).toBe(r6(1_100_000 / inc)); // pembayaran utang PAYABLE di jendela (piutang & Desember tidak termasuk)
    expect(ds.status).toBe("good");

    const inv = a.health[4]!;
    expect(inv.value).toBe(r6(w.investment / w.assets));
    expect(inv.status).toBe("info");
  });

  it("kekayaan asOf = hitungan tangan (kurs XTS, utang, piutang, portofolio)", async () => {
    const a = await getAnalytics(S.userId, { now: NOW });
    const w = wealthAt("2026-12-14");
    expect(a.wealth.totalAssets).toBe(m(w.assets));
    expect(a.wealth.totalLiabilities).toBe(m(w.liabilities));
    expect(a.wealth.netWorth).toBe(m(w.nw));
    expect(a.wealth.portfolioValue).toBe(m(1_000_000));
    expect(a.wealth.debtPayable).toBe(m(3_500_000));
    expect(a.wealth.debtReceivable).toBe(m(1_500_000));
    expect(a.wealth.liquidBalance).toBe(m(w.liquid));
    expect(a.wealth.investmentValue).toBe(m(w.investment));
  });

  it("MoM: pembanding dipotong ke 14 hari; YoY dan YTD", async () => {
    const a = await getAnalytics(S.userId, { now: NOW });
    expect(a.mom.truncated).toBe(true);
    expect(a.mom.currentRange).toEqual({ start: "2026-12-01", end: "2026-12-14" });
    expect(a.mom.previousRange).toEqual({ start: "2026-11-01", end: "2026-11-14" });
    const cur = { inc: incomeIn("2026-12-01", "2026-12-14"), exp: expenseIn("2026-12-01", "2026-12-14") };
    const prev = { inc: incomeIn("2026-11-01", "2026-11-14"), exp: expenseIn("2026-11-01", "2026-11-14") };
    expect(cur).toEqual({ inc: 10_000_000, exp: 3_500_000 });
    expect(prev).toEqual({ inc: 10_050_000, exp: 6_000_000 });
    expect(a.mom.current).toEqual({
      income: m(cur.inc),
      expense: m(cur.exp),
      net: m(cur.inc - cur.exp),
      savingRate: r6((cur.inc - cur.exp) / cur.inc),
    });
    expect(a.mom.previous.expense).toBe(m(prev.exp));
    expect(a.mom.expense).toEqual({ current: m(3_500_000), previous: m(6_000_000), diff: m(-2_500_000), change: r6(-2_500_000 / 6_000_000) });
    expect(a.mom.income.change).toBe(r6((10_000_000 - 10_050_000) / 10_050_000));

    expect(a.yoy.truncated).toBe(true);
    expect(a.yoy.previousRange).toEqual({ start: "2025-12-01", end: "2025-12-14" });
    expect(a.yoy.previous.income).toBe(m(incomeIn("2025-12-01", "2025-12-14")));
    expect(a.yoy.previous.expense).toBe(m(3_000_000)); // bensin tanggal 15 belum termasuk

    expect(a.ytd.currentRange).toEqual({ start: "2026-01-01", end: "2026-12-14" });
    expect(a.ytd.previousRange).toEqual({ start: "2025-01-01", end: "2025-12-14" });
    expect(a.ytd.current.income).toBe(m(incomeIn("2026-01-01", "2026-12-14")));
    expect(a.ytd.previous.expense).toBe(m(expenseIn("2025-01-01", "2025-12-14")));
    expect(a.ytd.previous.expense).toBe(m(4_000_000 + 3_000_000));
  });

  it("kategori induk: pemasukan & pengeluaran, urut |selisih MoM|, jumlah = total arus kas", async () => {
    const a = await getAnalytics(S.userId, { now: NOW });
    const makan = a.categories.find((c) => c.name === "Makanan & Minuman")!;
    expect(makan).toMatchObject({
      kind: "EXPENSE",
      current: m(3_000_000),
      previous: m(6_000_000),
      sameMonthLastYear: m(3_000_000),
      diffMoM: m(-3_000_000),
    });
    expect(makan.changeMoM).toBe("-0.500000");
    expect(makan.changeYoY).toBe("0.000000");
    expect(makan.categoryId).toBe(await catId(S.userId, "Makanan & Minuman"));
    const hiburan = a.categories.find((c) => c.name === "Hiburan")!;
    expect(hiburan).toMatchObject({ current: m(500_000), previous: m(0), changeMoM: null });
    expect(a.categories[0]!.name).toBe("Makanan & Minuman");
    const gaji = a.categories.find((c) => c.name === "Gaji")!;
    expect(gaji.kind).toBe("INCOME");
    const abs = a.categories.map((c) => Math.abs(Number(c.diffMoM)));
    expect([...abs].sort((x, y) => y - x)).toEqual(abs);
    const totalExpense = sum(a.categories.filter((c) => c.kind === "EXPENSE").map((c) => Number(c.current)));
    expect(totalExpense).toBe(Number(a.mom.current.expense));
    const totalIncome = sum(a.categories.filter((c) => c.kind === "INCOME").map((c) => Number(c.current)));
    expect(totalIncome).toBe(Number(a.mom.current.income));
  });

  it("tabel tahunan: 12 bulan 2026 dan 2025 + total, cocok hitungan tangan", async () => {
    const a = await getAnalytics(S.userId, { now: NOW });
    expect(a.yearly.current.year).toBe(2026);
    expect(a.yearly.previous.year).toBe(2025);
    expect(a.yearly.current.months).toHaveLength(12);
    const oct = a.yearly.current.months[9]!;
    expect(oct).toMatchObject({ month: "2026-10", income: m(10_000_000), expense: m(expenseIn("2026-10-01", "2026-10-31")) });
    expect(oct.expense).toBe(m(4_702_500));
    expect(a.yearly.current.months[11]).toMatchObject({ month: "2026-12", income: m(10_000_000), expense: m(3_500_000) });
    expect(a.yearly.current.total.income).toBe(m(incomeIn("2026-01-01", "2026-12-31")));
    expect(a.yearly.current.total.expense).toBe(m(expenseIn("2026-01-01", "2026-12-31")));
    expect(a.yearly.previous.months[10]).toMatchObject({ month: "2025-11", income: m(10_000_000), expense: m(4_000_000) });
    expect(a.yearly.previous.months[0]!.savingRate).toBeNull(); // Januari 2025 tanpa data
  });

  it("insight memuat lonjakan kategori Makan di bulan selesai terakhir", async () => {
    const a = await getAnalyticsWithInsights(S.userId, { now: NOW });
    const spike = a.insights.find((i) => i.ruleId === "category-spike")!;
    expect(spike.key).toBe(`category-spike:${await catId(S.userId, "Makanan & Minuman")}:2026-11`);
    expect(spike.severity).toBe("warning");
    expect(a.insights.find((i) => i.ruleId === "monthly-deficit")).toBeUndefined();
    expect(a.insights[0]!.severity).toBe("warning");
  });
});

describe("getAnalytics bulan lain", () => {
  it("bulan selesai (Okt 2026): asOf akhir bulan, tanpa pemotongan, jendela Agu-Okt", async () => {
    const a = await getAnalytics(S.userId, { month: ym("2026-10"), now: NOW });
    expect(a.running).toBe(false);
    expect(a.asOf).toBe("2026-10-31");
    expect(a.window.months).toEqual(["2026-08", "2026-09", "2026-10"]);
    expect(a.mom.truncated).toBe(false);
    expect(a.mom.current.expense).toBe(m(4_702_500));
    expect(a.mom.previous.expense).toBe(m(4_000_000));
    const w = wealthAt("2026-10-31");
    expect(a.wealth.netWorth).toBe(m(w.nw)); // pengeluaran 31 Okt tepat di titik ikut dihitung
    expect(a.wealth.portfolioValue).toBe(m(900_000));
    expect(a.ytd.currentRange).toEqual({ start: "2026-01-01", end: "2026-10-31" });
  });

  it("Januari: jendela melewati batas tahun dan MoM ke Desember tahun lalu", async () => {
    const a = await getAnalytics(S.userId, { month: ym("2026-01"), now: NOW });
    expect(a.window.months).toEqual(["2025-11", "2025-12", "2026-01"]);
    expect(a.window.n).toBe(3);
    expect(a.mom.previousRange).toEqual({ start: "2025-12-01", end: "2025-12-31" });
    expect(a.mom.current.income).toBe(m(10_000_000));
    expect(a.yearly.current.year).toBe(2026);
  });

  it("bulan setelah bulan ini ditolak (400); bulan ini diterima", async () => {
    await expect(getAnalytics(S.userId, { month: ym("2027-01"), now: NOW })).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
    await expect(getAnalytics(S.userId, { month: ym("2026-12"), now: NOW })).resolves.toBeTruthy();
  });
});

describe("kasus tepi", () => {
  it("user tanpa data: nol, metrik na, tanpa error, tanpa insight", async () => {
    const userId = await makeUser("ana-empty");
    users.push(userId);
    const a = await getAnalyticsWithInsights(userId, { now: NOW });
    expect(a.hasData).toBe(false);
    expect(a.health.every((h) => h.status === "na")).toBe(true);
    expect(a.window.n).toBe(0);
    expect(a.mom.current).toEqual({ income: m(0), expense: m(0), net: m(0), savingRate: null });
    expect(a.categories).toEqual([]);
    expect(a.insights).toEqual([]);
    const h = await getNetWorthHistory(userId, { now: NOW });
    expect(h.points).toEqual([]);
    expect(h.summary).toEqual({ latest: null, change1m: null, change12m: null, peak: null });
  });

  it("satu bulan data: n = 1, rata-rata pengeluaran memakai 1 bulan", async () => {
    const userId = await makeUser("ana-one");
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "1000000", openingDate: "2026-11-01" })).id;
    await mkTx(userId, { type: "INCOME", accountId: bank, categoryId: await catId(userId, "Gaji"), amount: "4000000", date: "2026-11-05" });
    await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: await catId(userId, "Belanja"), amount: "1000000", date: "2026-11-10" });
    const a = await getAnalytics(userId, { now: NOW });
    expect(a.window.n).toBe(1);
    expect(a.health[0]).toMatchObject({ value: "0.750000", status: "good" });
    // saldo 4jt / 1jt per bulan = 4 bulan; target 6 -> cukup (>= 3)
    expect(a.health[1]).toMatchObject({ value: "4.00", status: "fair" });
  });

  it("mata uang tanpa kurs masuk missingRates dan tidak dihitung", async () => {
    const userId = await makeUser("ana-miss");
    users.push(userId);
    await mkAccount(userId, "BCA", { opening: "1000", openingDate: "2026-01-01" });
    const xtx = (await mkAccount(userId, "Dompet XTX", { currency: "XTX", opening: "500", openingDate: "2026-01-01" })).id;
    await mkTx(userId, { type: "INCOME", accountId: xtx, categoryId: await catId(userId, "Gaji"), amount: "70", date: "2026-11-05" });
    const a = await getAnalyticsWithInsights(userId, { now: NOW });
    expect(a.missingRates).toEqual(["XTX"]);
    expect(a.wealth.totalAssets).toBe(m(1000));
    expect(a.mom.previous.income).toBe(m(0));
    expect(a.insights.some((i) => i.ruleId === "missing-rates")).toBe(true);
  });

  it("akun arsip bersaldo tetap ikut dana darurat; transaksi terhapus tidak dihitung", async () => {
    const userId = await makeUser("ana-arch");
    users.push(userId);
    const old = await createAccountSvc(
      userId,
      createAccountSchema.parse({ name: "Lama", type: "BANK", openingBalance: "6000000", openingDate: "2026-09-01" }),
    );
    await db.account.update({ where: { id: old.id }, data: { archivedAt: new Date() } });
    const bank = (await mkAccount(userId, "BCA", { opening: "0", openingDate: "2026-09-01" })).id;
    await mkTx(userId, { type: "INCOME", accountId: bank, categoryId: await catId(userId, "Gaji"), amount: "3000000", date: "2026-10-05" });
    const gone = await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: await catId(userId, "Belanja"), amount: "900000", date: "2026-10-06" });
    await db.transaction.update({ where: { id: gone.transaction.id }, data: { deletedAt: new Date() } });
    await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: await catId(userId, "Belanja"), amount: "1000000", date: "2026-10-07" });
    const a = await getAnalytics(userId, { now: NOW });
    expect(a.wealth.liquidBalance).toBe(m(6_000_000 + 2_000_000));
    // transaksi pertama Okt 2026: jendela Sep-Nov memuat 2 bulan berdata, rata-rata pengeluaran 500rb
    expect(a.window.n).toBe(2);
    expect(a.health[1]!.value).toBe("16.00");
  });
});

describe("getNetWorthHistory dan kesetaraan dengan dashboard", () => {
  it("1y: 12 titik akhir bulan, titik terakhir = hari ini, nilai = hitungan tangan", async () => {
    const h = await getNetWorthHistory(S.userId, { range: "1y", now: NOW });
    expect(h.points).toHaveLength(12);
    expect(h.points.at(-1)!.date).toBe("2026-12-14");
    expect(h.points[0]!.date).toBe("2026-01-31");
    for (const p of h.points) {
      const w = wealthAt(p.date);
      expect(p.assets, p.date).toBe(m(w.assets));
      expect(p.liabilities, p.date).toBe(m(w.liabilities));
      expect(p.netWorth, p.date).toBe(m(w.nw));
      expect(p.portfolioValue).toBe(m(portfolioAt(p.date)));
      expect(p.debtPayable).toBe(m(remaining(PAYABLE, p.date)));
      expect(p.debtReceivable).toBe(m(remaining(RECEIVABLE, p.date)));
    }
    const oct = h.points.find((p) => p.date === "2026-10-31")!;
    expect(oct.netWorth).toBe(m(wealthAt("2026-10-31").nw));
  });

  it("ringkasan: perubahan 1 bulan, 12 bulan, titik tertinggi", async () => {
    const h = await getNetWorthHistory(S.userId, { range: "1y", now: NOW });
    const latest = wealthAt("2026-12-14").nw;
    const nov = wealthAt("2026-11-30").nw;
    expect(h.summary.latest!.date).toBe("2026-12-14");
    expect(h.summary.change1m).toEqual({ previousDate: "2026-11-30", previous: m(nov), diff: m(latest - nov), change: r6((latest - nov) / nov) });
    const dec2025 = wealthAt("2025-12-31").nw;
    expect(h.summary.change12m).toMatchObject({ previousDate: "2025-12-31", previous: m(dec2025), diff: m(latest - dec2025) });
    const best = h.points.reduce((a, b) => (Number(b.netWorth) > Number(a.netWorth) ? b : a));
    expect(h.summary.peak).toEqual({ date: best.date, netWorth: best.netWorth });
  });

  it("3y: bulan sebelum ada data dibuang (data mulai Okt 2025)", async () => {
    const h = await getNetWorthHistory(S.userId, { range: "3y", now: NOW });
    expect(h.points[0]!.date).toBe("2025-10-31");
    expect(h.points).toHaveLength(15);
    expect(h.summary.change12m!.previousDate).toBe("2025-12-31");
  });

  it("series analitik identik dengan netWorthHistory dashboard (waktu nyata)", async () => {
    const dash = await getDashboard(S.userId, dashboardQuery.parse({ period: "this_month" }));
    const h = await getNetWorthHistory(S.userId, { range: "1y" });
    expect(h.points.map((p) => [p.date, p.assets, p.liabilities, p.netWorth])).toEqual(
      dash.netWorthHistory.map((p) => [p.date, p.assets, p.liabilities, p.netWorth]),
    );
    const a = await getAnalytics(S.userId);
    expect(a.wealth.totalAssets).toBe(dash.wealth.totalAssets);
    expect(a.wealth.totalLiabilities).toBe(dash.wealth.totalLiabilities);
    expect(a.wealth.netWorth).toBe(dash.wealth.netWorth);
    expect(a.wealth.investmentValue).toBe(dash.wealth.investmentValue);
    expect(a.wealth.portfolioValue).toBe(dash.wealth.portfolioValue);
    expect(a.wealth.debtPayable).toBe(dash.wealth.debtPayable);
    expect(a.wealth.debtReceivable).toBe(dash.wealth.debtReceivable);
  });

  it("arus kas analitik = arus kas dashboard untuk periode yang sama", async () => {
    const dash = await getDashboard(S.userId, dashboardQuery.parse({ period: "custom", from: "2026-10-01", to: "2026-10-31" }));
    const a = await getAnalytics(S.userId, { month: ym("2026-10"), now: NOW });
    expect(a.mom.current.income).toBe(dash.flow.income);
    expect(a.mom.current.expense).toBe(dash.flow.expense);
    expect(a.mom.current.net).toBe(dash.flow.net);
    expect(Number(a.mom.current.savingRate)).toBeCloseTo(dash.flow.savingRate!, 5);
  });
});

describe("deret bulanan dan kategori per bulan (untuk laporan)", () => {
  it("getMonthlySeries: arus kas + kekayaan akhir bulan cocok getAnalytics dan hitungan tangan", async () => {
    const s = await getMonthlySeries(S.userId, { from: ym("2025-09"), to: ym("2026-12"), now: NOW });
    expect(s.rows).toHaveLength(16);
    expect(s.rows[0]).toMatchObject({ month: "2025-09", income: m(0), assets: null, netWorth: null }); // sebelum ada data
    const oct = s.rows.find((r) => r.month === "2026-10")!;
    expect(oct).toMatchObject({ income: m(10_000_000), expense: m(4_702_500), netWorth: m(wealthAt("2026-10-31").nw) });
    const dec = s.rows.at(-1)!;
    expect(dec.netWorth).toBe(m(wealthAt("2026-12-14").nw)); // bulan berjalan: hari ini
    const a = await getAnalytics(S.userId, { now: NOW });
    const year = a.yearly.current.months.find((x) => x.month === "2026-10")!;
    expect(oct.expense).toBe(year.expense);
    expect(oct.savingRate).toBe(year.savingRate);
    await expect(getMonthlySeries(S.userId, { from: ym("2026-02"), to: ym("2026-01"), now: NOW })).rejects.toMatchObject({ status: 400 });
    await expect(getMonthlySeries(S.userId, { from: ym("2010-01"), to: ym("2026-01"), now: NOW })).rejects.toMatchObject({ status: 400 });
  });

  it("getCategoryMonthly: jumlah per kategori induk per bulan", async () => {
    const c = await getCategoryMonthly(S.userId, { from: ym("2026-10"), to: ym("2026-11") });
    const pick = (month: string, kind: string, name: string) =>
      c.rows.find((r) => r.month === month && r.kind === kind && r.category === name)?.amount;
    expect(pick("2026-10", "EXPENSE", "Belanja")).toBe(m(400_000));
    expect(pick("2026-11", "EXPENSE", "Makanan & Minuman")).toBe(m(6_000_000));
    expect(pick("2026-11", "INCOME", "Gaji")).toBe(m(10_000_000 + 500)); // termasuk 50 XTS x 10
    const expenseOct = sum(c.rows.filter((r) => r.month === "2026-10" && r.kind === "EXPENSE").map((r) => Number(r.amount)));
    expect(expenseOct).toBe(4_702_500);
    const months = c.rows.map((r) => r.month);
    expect([...months].sort()).toEqual(months);
  });
});

describe("bundle", () => {
  it("raw memuat 13 titik riwayat dan arus kas terkonversi untuk insight", async () => {
    const b = await getAnalyticsBundle(S.userId, { now: NOW });
    expect(b.raw.snapshots).toHaveLength(13);
    expect(b.raw.snapshots.at(-1)!.date).toBe("2026-12-14");
    expect(b.raw.flows.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Route API
// ---------------------------------------------------------------------------
describe("GET /api/v1/analytics dan /analytics/net-worth", () => {
  const A = {} as TestAccount;
  const B = {} as TestAccount;
  let tokenReports = "";
  let tokenWrite = "";

  beforeAll(async () => {
    Object.assign(A, await createAccount("anaa"));
    Object.assign(B, await createAccount("anab"));
    accountsToDelete.push(A.userId, B.userId);
    const bank = (await mkAccount(A.userId, "BCA", { opening: "1000000", openingDate: "2026-01-01" })).id;
    await mkTx(A.userId, { type: "INCOME", accountId: bank, categoryId: await catId(A.userId, "Gaji"), amount: "5000000", date: "2026-03-02" });
    tokenReports = (await createToken(A.cookie, { scopes: ["reports:read"] })).token;
    tokenWrite = (await createToken(A.cookie, { scopes: ["transactions:write"] })).token;
  });

  const routes = [
    ["/api/v1/analytics?month=2026-03", analyticsRoute.GET],
    ["/api/v1/analytics/net-worth?range=3y", netWorthRoute.GET],
  ] as const;

  it.each(routes)("401 tanpa autentikasi: %s", async (url, handler) => {
    expect((await call(handler, url)).status).toBe(401);
  });

  it.each(routes)("200 dengan sesi dan dengan token reports:read: %s", async (url, handler) => {
    expect((await call(handler, url, { cookie: A.cookie })).status).toBe(200);
    expect((await call(handler, url, { bearer: tokenReports })).status).toBe(200);
  });

  it.each(routes)("403 token tanpa reports:read, 401 token palsu: %s", async (url, handler) => {
    expect((await call(handler, url, { bearer: tokenWrite })).status).toBe(403);
    expect((await call(handler, url, { bearer: "fin_tokenpalsu" })).status).toBe(401);
  });

  it("analytics: bentuk respons, angka, dan no-store", async () => {
    const r = await call(analyticsRoute.GET, "/api/v1/analytics?month=2026-03", { cookie: A.cookie });
    expect(r.res.headers.get("cache-control")).toBe("no-store");
    expect(r.data.month).toBe("2026-03");
    expect(r.data.mom.current.income).toBe(m(5_000_000));
    expect(r.data.wealth.netWorth).toBe(m(6_000_000));
    for (const k of ["health", "categories", "insights", "missingRates"]) expect(Array.isArray(r.data[k]), k).toBe(true);
    expect(r.data.health).toHaveLength(5);
    expect(r.data.health[0]).toEqual(
      expect.objectContaining({ key: "savingRate", formula: expect.any(String), thresholds: expect.any(String) }),
    );
    expect(r.data.yearly.current.months).toHaveLength(12);
  });

  it("analytics: bulan setelah bulan ini 400; format salah 422; tanpa query = bulan ini", async () => {
    expect((await call(analyticsRoute.GET, "/api/v1/analytics?month=2999-01", { cookie: A.cookie })).status).toBe(400);
    expect((await call(analyticsRoute.GET, "/api/v1/analytics?month=2026-13", { cookie: A.cookie })).status).toBe(422);
    expect((await call(analyticsRoute.GET, "/api/v1/analytics?month=2026-3", { cookie: A.cookie })).status).toBe(422);
    const r = await call(analyticsRoute.GET, "/api/v1/analytics", { cookie: A.cookie });
    expect(r.status).toBe(200);
    expect(r.data.running).toBe(true);
  });

  it("insight tujuan tabungan hanya untuk sesi atau token yang juga punya planning:read", async () => {
    // Tujuan dengan deadline dekat tanpa setoran = tidak sesuai jalur (goal-off-track memuat nama & kekurangan).
    await createGoal(A.userId, createGoalSchema.parse({ name: "Rahasia Liburan", targetAmount: "90000000", deadline: "2027-02-28" }));
    const tokenPlanning = (await createToken(A.cookie, { scopes: ["reports:read", "planning:read"] })).token;
    const goalIds = (r: { data: { insights: { ruleId: string }[] } }) => r.data.insights.filter((i) => i.ruleId === "goal-off-track");

    const viaSession = await call(analyticsRoute.GET, "/api/v1/analytics", { cookie: A.cookie });
    expect(goalIds(viaSession)).toHaveLength(1);
    const viaPlanning = await call(analyticsRoute.GET, "/api/v1/analytics", { bearer: tokenPlanning });
    expect(goalIds(viaPlanning)).toHaveLength(1);
    const viaReportsOnly = await call(analyticsRoute.GET, "/api/v1/analytics", { bearer: tokenReports });
    expect(viaReportsOnly.status).toBe(200);
    expect(goalIds(viaReportsOnly)).toHaveLength(0);
    expect(JSON.stringify(viaReportsOnly.data)).not.toContain("Rahasia Liburan");
  });

  it("net-worth: range tidak dikenal 422; default 1y", async () => {
    expect((await call(netWorthRoute.GET, "/api/v1/analytics/net-worth?range=2y", { cookie: A.cookie })).status).toBe(422);
    const r = await call(netWorthRoute.GET, "/api/v1/analytics/net-worth", { cookie: A.cookie });
    expect(r.data.range).toBe("1y");
    expect(Array.isArray(r.data.points)).toBe(true);
  });

  it("isolasi user: B tidak melihat data A", async () => {
    const r = await call(analyticsRoute.GET, "/api/v1/analytics?month=2026-03", { cookie: B.cookie });
    expect(r.status).toBe(200);
    expect(r.data.hasData).toBe(false);
    expect(r.data.mom.current.income).toBe(m(0));
    expect(r.data.wealth.netWorth).toBe(m(0));
    expect(r.data.categories).toEqual([]);
    const nw = await call(netWorthRoute.GET, "/api/v1/analytics/net-worth", { cookie: B.cookie });
    expect(nw.data.points).toEqual([]);
  });
});
