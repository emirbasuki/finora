import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as dashboardRoute from "@/app/api/v1/dashboard/route";
import {
  addDays,
  addMonths,
  addYears,
  diffInDays,
  endOfMonth,
  endOfWeek,
  endOfYear,
  startOfMonth,
  startOfWeek,
  startOfYear,
  today,
  type DateOnly,
} from "@/lib/dates";
import { createAccountSchema, type AccountTypeValue } from "@/server/modules/accounts/accounts.schema";
import { createAccount as createAccountSvc, setAccountArchived } from "@/server/modules/accounts/accounts.service";
import { dashboardQuery } from "@/server/modules/dashboard/dashboard.schema";
import {
  bucketsIn,
  comparablePrevious,
  bucketStart,
  getDashboard,
  granularityFor,
  netWorthPoints,
} from "@/server/modules/dashboard/dashboard.service";
import { createInvestmentSchema, investmentTxSchema, priceSchema } from "@/server/modules/investments/investments.schema";
import {
  addInvestmentTransaction,
  createInvestment,
  upsertAssetPrice,
} from "@/server/modules/investments/investments.service";
import { createDebtSchema, debtPaymentSchema } from "@/server/modules/debts/debts.schema";
import { addDebtPayment, createDebt, setDebtStatus } from "@/server/modules/debts/debts.service";
import { deleteTransaction } from "@/server/modules/transactions/transactions.service";
import { createAccount, createToken, deleteAccount, type TestAccount } from "../support/auth-helpers";
import { call, catId, db, makeUser, mkAccount, mkTx, removeUsers } from "../support/finance";

const d = (v: string) => v as DateOnly;
const users: string[] = [];
const accountsToDelete: string[] = [];
const FX_CCY = "XTS";

const FX_FIXTURE_CLEANUP = () => db.fxRate.deleteMany({ where: { baseCurrency: { in: [FX_CCY, "XTX", "XTD"] } } });

beforeAll(FX_FIXTURE_CLEANUP);
afterAll(async () => {
  await FX_FIXTURE_CLEANUP();
  await removeUsers(users);
  for (const id of accountsToDelete) await deleteAccount(id);
  await db.$disconnect();
});

const q = (v: Record<string, string> = {}) => dashboardQuery.parse(v);
const custom = (from: string, to: string) => q({ period: "custom", from, to });
const m = (n: number) => n.toFixed(4);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// ---------------------------------------------------------------------------
// Helper murni
// ---------------------------------------------------------------------------
describe("helper murni dashboard", () => {
  it("granularityFor: <=31 hari day, <=92 week, selebihnya month", () => {
    const g = (s: string, e: string) => granularityFor({ start: d(s), end: d(e) });
    expect(g("2026-03-01", "2026-03-01")).toBe("day");
    expect(g("2026-03-01", "2026-03-31")).toBe("day"); // 31 hari
    expect(g("2026-03-01", "2026-04-01")).toBe("week"); // 32 hari
    expect(g("2026-03-01", "2026-05-31")).toBe("week"); // 92 hari
    expect(g("2026-03-01", "2026-06-01")).toBe("month"); // 93 hari
    expect(g("2026-01-01", "2026-12-31")).toBe("month");
  });

  it("bucketStart: minggu dimulai Senin", () => {
    expect(bucketStart(d("2026-03-01"), "week")).toBe("2026-02-23"); // Minggu -> Senin sebelumnya
    expect(bucketStart(d("2026-03-02"), "week")).toBe("2026-03-02"); // Senin
    expect(bucketStart(d("2026-03-08"), "week")).toBe("2026-03-02");
    expect(bucketStart(d("2026-03-17"), "month")).toBe("2026-03-01");
    expect(bucketStart(d("2026-03-17"), "day")).toBe("2026-03-17");
  });

  it("bucketsIn: lengkap termasuk bucket kosong dan berurutan", () => {
    expect(bucketsIn({ start: d("2026-03-30"), end: d("2026-04-02") }, "day")).toEqual([
      "2026-03-30",
      "2026-03-31",
      "2026-04-01",
      "2026-04-02",
    ]);
    const weeks = bucketsIn({ start: d("2026-03-01"), end: d("2026-05-31") }, "week");
    expect(weeks).toHaveLength(14);
    expect(weeks[0]).toBe("2026-02-23");
    expect(weeks.at(-1)).toBe("2026-05-25");
    for (const w of weeks) expect(new Date(`${w}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(bucketsIn({ start: d("2025-11-28"), end: d("2026-02-28") }, "month")).toEqual([
      "2025-11-01",
      "2025-12-01",
      "2026-01-01",
      "2026-02-01",
    ]);
  });

  it("comparablePrevious: periode berjalan dipotong; selesai/belum mulai tidak", () => {
    const r = (s: string, e: string) => ({ start: d(s), end: d(e) });
    // 13 Des: Des 1-13 vs Nov 1-13
    expect(comparablePrevious(r("2026-12-01", "2026-12-31"), r("2026-11-01", "2026-11-30"), d("2026-12-13"))).toEqual({
      range: r("2026-11-01", "2026-11-13"),
      truncated: true,
    });
    // periode sudah selesai
    expect(comparablePrevious(r("2026-03-01", "2026-03-31"), r("2026-02-01", "2026-02-28"), d("2026-12-13")).truncated).toBe(false);
    // periode belum mulai
    expect(comparablePrevious(r("2027-01-01", "2027-01-31"), r("2026-12-01", "2026-12-31"), d("2026-12-13"))).toEqual({
      range: r("2026-12-01", "2026-12-31"),
      truncated: false,
    });
    // hari ini = hari terakhir periode: tidak dipotong
    expect(comparablePrevious(r("2026-12-01", "2026-12-13"), r("2026-11-18", "2026-11-30"), d("2026-12-13")).truncated).toBe(false);
    // bulan sebelumnya lebih pendek: pemotongan tidak melewati akhir pembanding
    expect(comparablePrevious(r("2026-03-01", "2026-03-31"), r("2026-02-01", "2026-02-28"), d("2026-03-30"))).toEqual({
      range: r("2026-02-01", "2026-02-28"),
      truncated: false,
    });
  });

  it("netWorthPoints: 12 titik, akhir bulan, titik terakhir = asOf", () => {
    const p = netWorthPoints(d("2026-03-18"));
    expect(p).toHaveLength(12);
    expect(p[0]).toBe("2025-04-30");
    expect(p[9]).toBe("2026-01-31");
    expect(p[10]).toBe("2026-02-28");
    expect(p[11]).toBe("2026-03-18");
    expect(netWorthPoints(d("2024-03-31")).at(-2)).toBe("2024-02-29");
  });
});

// ---------------------------------------------------------------------------
// Skenario realistis multi-bulan
// ---------------------------------------------------------------------------
type Meta = { type: AccountTypeValue; inNetWorth: boolean; archived: boolean };
type Row = { acc: string; date: string; amount: number; kind: "INCOME" | "EXPENSE" | "OTHER"; root?: string };

const S: {
  userId: string;
  ledger: Row[];
  meta: Record<string, Meta>;
  ids: Record<string, string>;
  deletedId: string;
} = { userId: "", ledger: [], meta: {}, ids: {}, deletedId: "" };

/** Perhitungan manual, independen dari service: semua dari ledger polos (angka bulat Rupiah). */
const balanceAt = (acc: string, asOf: string) => sum(S.ledger.filter((r) => r.acc === acc && r.date <= asOf).map((r) => r.amount));
function wealthAt(asOf: string) {
  let assets = 0;
  let liabilities = 0;
  let savings = 0;
  let investment = 0;
  const alloc: Record<string, number> = {};
  for (const [acc, meta] of Object.entries(S.meta)) {
    if (!meta.inNetWorth) continue; // akun diarsipkan tetap dihitung
    const b = balanceAt(acc, asOf);
    if (b > 0) {
      assets += b;
      alloc[meta.type] = (alloc[meta.type] ?? 0) + b;
    }
    if (b < 0) liabilities += -b;
    if (meta.type === "SAVINGS") savings += b;
    if (meta.type === "INVESTMENT") investment += b;
  }
  return { assets, liabilities, savings, investment, nw: assets - liabilities, alloc };
}
const incomeIn = (from: string, to: string) =>
  sum(S.ledger.filter((r) => r.kind === "INCOME" && r.date >= from && r.date <= to).map((r) => r.amount));
const expenseIn = (from: string, to: string) =>
  -sum(S.ledger.filter((r) => r.kind === "EXPENSE" && r.date >= from && r.date <= to).map((r) => r.amount));

beforeAll(async () => {
  const userId = await makeUser("dash");
  users.push(userId);
  S.userId = userId;

  const mk = async (key: string, type: AccountTypeValue, opening: string, openingDate: string, opts: { inNetWorth?: boolean } = {}) => {
    const acc = await createAccountSvc(
      userId,
      createAccountSchema.parse({
        name: key,
        type,
        openingBalance: opening,
        openingDate,
        includeInNetWorth: opts.inNetWorth ?? true,
      }),
    );
    S.ids[key] = acc.id;
    S.meta[key] = { type, inNetWorth: opts.inNetWorth ?? true, archived: false };
    S.ledger.push({ acc: key, date: openingDate, amount: Number(opening), kind: "OTHER" });
  };
  await mk("BCA", "BANK", "10000000", "2025-12-31");
  await mk("Kartu Kredit", "CREDIT_CARD", "-2000000", "2026-01-10");
  await mk("Tabungan", "SAVINGS", "5000000", "2026-01-05");
  await mk("Reksa", "INVESTMENT", "3000000", "2026-02-01");
  await mk("GoPay", "EWALLET", "100000", "2026-01-01");
  await mk("Lama", "BANK", "700000", "2026-01-01");
  await setAccountArchived(userId, S.ids.Lama!, true);
  S.meta.Lama!.archived = true;
  await mk("Tersembunyi", "OTHER", "900000", "2026-01-01", { inNetWorth: false });

  const cat = {
    makan: await catId(userId, "Makan di Luar", "Makanan & Minuman"),
    dapur: await catId(userId, "Belanja Dapur", "Makanan & Minuman"),
    bensin: await catId(userId, "Bensin", "Transportasi"),
    belanja: await catId(userId, "Belanja"),
    listrik: await catId(userId, "Listrik", "Tagihan & Utilitas"),
    hiburan: await catId(userId, "Hiburan"),
    gaji: await catId(userId, "Gaji"),
    bonus: await catId(userId, "Bonus"),
  };

  const income = async (acc: string, categoryId: string, amount: number, date: string) => {
    await mkTx(userId, { type: "INCOME", accountId: S.ids[acc], categoryId, amount: String(amount), date });
    S.ledger.push({ acc, date, amount, kind: "INCOME" });
  };
  const expense = async (acc: string, categoryId: string, amount: number, date: string, root: string, refund = false) => {
    await mkTx(userId, { type: "EXPENSE", accountId: S.ids[acc], categoryId, amount: String(amount), date, isRefund: refund });
    S.ledger.push({ acc, date, amount: refund ? amount : -amount, kind: "EXPENSE", root });
  };

  await income("BCA", cat.gaji, 8_000_000, "2026-02-05");
  await expense("BCA", cat.makan, 500_000, "2026-02-10", "Makanan & Minuman");

  await income("BCA", cat.gaji, 9_000_000, "2026-03-01");
  await income("BCA", cat.bonus, 1_000_000, "2026-03-02");
  await expense("BCA", cat.makan, 300_000, "2026-03-03", "Makanan & Minuman");
  await expense("BCA", cat.dapur, 200_000, "2026-03-04", "Makanan & Minuman");
  await expense("Kartu Kredit", cat.bensin, 150_000, "2026-03-05", "Transportasi");
  await expense("BCA", cat.belanja, 400_000, "2026-03-06", "Belanja");
  await expense("BCA", cat.belanja, 100_000, "2026-03-07", "Belanja", true); // refund
  // transfer 2.000.000 BCA -> Tabungan dengan biaya 2.500 (EXPENSE terpisah di Biaya Admin & Bank)
  await mkTx(userId, {
    type: "TRANSFER",
    fromAccountId: S.ids.BCA,
    toAccountId: S.ids.Tabungan,
    amount: "2000000",
    fee: "2500",
    date: "2026-03-10",
  });
  S.ledger.push({ acc: "BCA", date: "2026-03-10", amount: -2_000_000, kind: "OTHER" });
  S.ledger.push({ acc: "Tabungan", date: "2026-03-10", amount: 2_000_000, kind: "OTHER" });
  S.ledger.push({ acc: "BCA", date: "2026-03-10", amount: -2_500, kind: "EXPENSE", root: "Biaya Admin & Bank" });
  // penyesuaian saldo +50.000
  await mkTx(userId, { type: "ADJUSTMENT", accountId: S.ids.BCA, amount: "50000", date: "2026-03-12" });
  S.ledger.push({ acc: "BCA", date: "2026-03-12", amount: 50_000, kind: "OTHER" });
  // e-wallet menjadi negatif
  await expense("GoPay", cat.hiburan, 250_000, "2026-03-15", "Hiburan");
  await expense("BCA", cat.listrik, 600_000, "2026-03-20", "Tagihan & Utilitas");

  // transaksi yang dihapus (soft delete): tidak boleh dihitung dan TIDAK masuk ledger manual
  const del = await mkTx(userId, { type: "EXPENSE", accountId: S.ids.BCA, categoryId: cat.makan, amount: "5000000", date: "2026-03-25" });
  S.deletedId = del.transaction.id;
  await deleteTransaction(userId, S.deletedId);

  // transaksi masa depan: ada di ledger manual (supaya filter tanggal manual yang menyingkirkannya)
  await income("BCA", cat.gaji, 99_000_000, "2099-01-01");
});

const MARCH = custom("2026-03-01", "2026-03-31");

describe("skenario realistis (Maret 2026) vs perhitungan manual", () => {
  it("angka kunci cocok dengan hitungan tangan (sanity)", () => {
    // Dihitung manual di atas kertas, bukan dari ledger test, supaya helper test tidak ikut salah.
    expect(incomeIn("2026-03-01", "2026-03-31")).toBe(10_000_000);
    expect(expenseIn("2026-03-01", "2026-03-31")).toBe(1_802_500);
    expect(balanceAt("BCA", "2026-03-31")).toBe(24_147_500);
    // + akun arsip "Lama" 700.000 (diarsipkan tetap dihitung); "Tersembunyi" 900.000 tidak
    expect(wealthAt("2026-03-31")).toMatchObject({ assets: 34_847_500, liabilities: 2_300_000, nw: 32_547_500 });
  });

  it("arus kas: pemasukan, pengeluaran, net, saving rate, pembanding", async () => {
    const r = await getDashboard(S.userId, MARCH);
    expect(r.baseCurrency).toBe("IDR");
    expect(r.period).toBe("custom");
    expect(r.range).toEqual({ start: "2026-03-01", end: "2026-03-31" });
    expect(r.previous).toEqual({ start: "2026-01-29", end: "2026-02-28" });
    expect(r.asOf).toBe("2026-03-31");
    expect(r.granularity).toBe("day");

    expect(r.flow.income).toBe(m(10_000_000));
    expect(r.flow.expense).toBe(m(1_802_500));
    expect(r.flow.net).toBe(m(8_197_500));
    expect(r.flow.savingRate).toBeCloseTo(8_197_500 / 10_000_000, 10);

    // periode sebelumnya 29 Jan - 28 Feb: gaji 8jt, makan 500rb (saldo awal/penyesuaian tidak dihitung)
    expect(r.flow.previous.income).toBe(m(incomeIn("2026-01-29", "2026-02-28")));
    expect(r.flow.previous.income).toBe(m(8_000_000));
    expect(r.flow.previous.expense).toBe(m(500_000));
    expect(r.flow.previous.net).toBe(m(7_500_000));
    expect(r.flow.previous.savingRate).toBeCloseTo(0.9375, 10);
  });

  it("kekayaan: aset, liabilitas, net worth, tabungan, investasi", async () => {
    const r = await getDashboard(S.userId, MARCH);
    const w = wealthAt("2026-03-31");
    expect(r.wealth.totalAssets).toBe(m(w.assets));
    expect(r.wealth.totalLiabilities).toBe(m(w.liabilities));
    expect(r.wealth.netWorth).toBe(m(w.nw));
    expect(r.wealth.totalSavings).toBe(m(w.savings));
    expect(r.wealth.investmentValue).toBe(m(w.investment));
    expect(r.wealth.totalSavings).toBe(m(7_000_000));
    expect(r.wealth.investmentValue).toBe(m(3_000_000));
    // kartu kredit (-2.150.000) + e-wallet minus (-150.000) = liabilitas
    expect(r.wealth.totalLiabilities).toBe(m(2_300_000));
    expect(r.missingRates).toEqual([]);
  });

  it("akun diarsipkan tetap dihitung; includeInNetWorth=false tidak", async () => {
    const r = await getDashboard(S.userId, MARCH);
    // 34.147.500 (akun aktif) + 700.000 (arsip); 900.000 akun tersembunyi tidak ikut
    expect(r.wealth.totalAssets).toBe(m(34_847_500));
    expect(r.allocation.find((a) => a.type === "OTHER")).toBeUndefined();
  });

  it("alokasi: saldo positif per tipe akun, urut terbesar, share jumlah 1", async () => {
    const r = await getDashboard(S.userId, MARCH);
    const w = wealthAt("2026-03-31");
    expect(r.allocation.map((a) => a.type)).toEqual(["BANK", "SAVINGS", "INVESTMENT"]);
    for (const a of r.allocation) {
      expect(a.amount).toBe(m(w.alloc[a.type]!));
      expect(a.share).toBeCloseTo(w.alloc[a.type]! / w.assets, 10);
    }
    expect(sum(r.allocation.map((a) => a.share))).toBeCloseTo(1, 10);
    // saldo negatif (kartu kredit, GoPay) tidak muncul di alokasi
    expect(r.allocation.find((a) => a.type === "CREDIT_CARD" || a.type === "EWALLET")).toBeUndefined();
  });

  it("transfer/penyesuaian tidak dihitung sebagai pemasukan/pengeluaran; biaya masuk Biaya Admin & Bank", async () => {
    const r = await getDashboard(S.userId, MARCH);
    // 2jt transfer & 50rb penyesuaian tidak ada di angka mana pun
    expect(r.flow.income).toBe(m(10_000_000));
    const fee = r.expenseByCategory.find((c) => c.name === "Biaya Admin & Bank");
    expect(fee?.amount).toBe(m(2_500));
    const day10 = r.incomeExpense.find((p) => p.bucket === "2026-03-10")!;
    expect(day10.income).toBe(m(0));
    expect(day10.expense).toBe(m(2_500));
    const day12 = r.incomeExpense.find((p) => p.bucket === "2026-03-12")!;
    expect(day12.income).toBe(m(0));
    expect(day12.expense).toBe(m(0));
  });

  it("refund mengurangi pengeluaran (bucket harian negatif, kategori turun)", async () => {
    const r = await getDashboard(S.userId, MARCH);
    const day7 = r.incomeExpense.find((p) => p.bucket === "2026-03-07")!;
    expect(day7.expense).toBe(m(-100_000));
    expect(day7.net).toBe(m(100_000));
    expect(r.expenseByCategory.find((c) => c.name === "Belanja")?.amount).toBe(m(300_000));
  });

  it("incomeExpense harian: 31 bucket, terisi benar, jumlah = flow", async () => {
    const r = await getDashboard(S.userId, MARCH);
    expect(r.incomeExpense).toHaveLength(31);
    expect(r.incomeExpense[0]!.bucket).toBe("2026-03-01");
    expect(r.incomeExpense.at(-1)!.bucket).toBe("2026-03-31");
    for (const p of r.incomeExpense) {
      expect(p.income).toBe(m(incomeIn(p.bucket, p.bucket)));
      expect(p.expense).toBe(m(expenseIn(p.bucket, p.bucket)));
      expect(p.net).toBe(m(incomeIn(p.bucket, p.bucket) - expenseIn(p.bucket, p.bucket)));
    }
    // bucket kosong tetap ada dengan 0
    expect(r.incomeExpense.find((p) => p.bucket === "2026-03-31")).toEqual({
      bucket: "2026-03-31",
      income: m(0),
      expense: m(0),
      net: m(0),
    });
    expect(sum(r.incomeExpense.map((p) => Number(p.income)))).toBe(10_000_000);
  });

  it("expenseByCategory: subkategori digulung ke induk, urut turun, share jumlah 1", async () => {
    const r = await getDashboard(S.userId, MARCH);
    expect(r.expenseByCategory.map((c) => [c.name, c.amount])).toEqual([
      ["Tagihan & Utilitas", m(600_000)],
      ["Makanan & Minuman", m(500_000)],
      ["Belanja", m(300_000)],
      ["Hiburan", m(250_000)],
      ["Transportasi", m(150_000)],
      ["Biaya Admin & Bank", m(2_500)], // 6 kategori: sisa tunggal tidak dilipat jadi "Lainnya"
    ]);
    const parent = await catId(S.userId, "Makanan & Minuman");
    expect(r.expenseByCategory[1]!.categoryId).toBe(parent);
    expect(sum(r.expenseByCategory.map((c) => c.share))).toBeCloseTo(1, 10);
    expect(sum(r.expenseByCategory.map((c) => Number(c.amount)))).toBe(Number(r.flow.expense));
    for (const c of r.expenseByCategory) expect(c.share).toBeCloseTo(Number(c.amount) / 1_802_500, 10);
  });

  it("transaksi terhapus & masa depan tidak ikut dihitung", async () => {
    const r = await getDashboard(S.userId, MARCH);
    expect(r.flow.expense).toBe(m(1_802_500)); // bukan +5.000.000
    expect(r.wealth.totalAssets).toBe(m(34_847_500)); // bukan +99.000.000
    const future = await getDashboard(S.userId, custom("2099-01-01", "2099-01-31"));
    expect(future.flow.income).toBe(m(99_000_000)); // arus periode memang menghitung tanggal di dalamnya
    // ... tetapi kekayaan dihitung per hari ini saja
    expect(future.asOf).toBe(today());
    expect(future.wealth.netWorth).toBe(m(wealthAt(today()).nw));
    expect(future.wealth.netWorth).toBe(m(32_547_500));
  });

  it("netWorthHistory: titik akhir bulan, nilai cocok, bulan kosong di depan dipangkas", async () => {
    const r = await getDashboard(S.userId, MARCH);
    expect(r.netWorthHistory.map((p) => p.date)).toEqual(["2025-12-31", "2026-01-31", "2026-02-28", "2026-03-31"]);
    for (const p of r.netWorthHistory) {
      const w = wealthAt(p.date);
      expect(p.assets).toBe(m(w.assets));
      expect(p.liabilities).toBe(m(w.liabilities));
      expect(p.netWorth).toBe(m(w.nw));
    }
    expect(r.netWorthHistory.map((p) => p.netWorth)).toEqual([m(10_000_000), m(13_800_000), m(24_300_000), m(32_547_500)]);
    expect(r.netWorthHistory.at(-1)!.netWorth).toBe(r.wealth.netWorth);
  });

  it("monthlyCashFlow: 12 bulan berakhir di bulan akhir periode", async () => {
    const r = await getDashboard(S.userId, MARCH);
    expect(r.monthlyCashFlow).toHaveLength(12);
    expect(r.monthlyCashFlow[0]!.bucket).toBe("2025-04-01");
    expect(r.monthlyCashFlow[11]!.bucket).toBe("2026-03-01");
    for (const p of r.monthlyCashFlow) {
      const end = endOfMonth(p.bucket as DateOnly);
      expect(p.income).toBe(m(incomeIn(p.bucket, end)));
      expect(p.expense).toBe(m(expenseIn(p.bucket, end)));
    }
    expect(r.monthlyCashFlow[10]).toMatchObject({ bucket: "2026-02-01", income: m(8_000_000), expense: m(500_000) });
    expect(r.monthlyCashFlow[11]).toMatchObject({ income: m(10_000_000), expense: m(1_802_500) });
  });

  it("transaksi terbaru: maksimal 8, terbaru dulu, hanya milik user", async () => {
    expect((await getDashboard(S.userId, MARCH)).recent).toBeUndefined();
    expect((await getDashboard(S.userId, MARCH, { includeRecent: false })).recent).toBeUndefined();
    const r = await getDashboard(S.userId, MARCH, { includeRecent: true });
    expect(r.recent).toHaveLength(8);
    const dates = r.recent!.map((t) => t.date as string);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(r.recent![0]!.date).toBe("2099-01-01");
    expect(r.recent!.some((t) => t.id === S.deletedId)).toBe(false);
    const own = await db.transaction.findMany({ where: { id: { in: r.recent!.map((t) => t.id) } }, select: { userId: true } });
    expect(own.every((t) => t.userId === S.userId)).toBe(true);
  });

  it("wawasan as-of: rentang kustom lampau menampilkan kekayaan di akhir rentang", async () => {
    const r = await getDashboard(S.userId, custom("2026-02-01", "2026-02-28"));
    const w = wealthAt("2026-02-28");
    expect(r.asOf).toBe("2026-02-28");
    expect(r.wealth.totalAssets).toBe(m(w.assets));
    expect(r.wealth.totalLiabilities).toBe(m(w.liabilities));
    expect(r.wealth.netWorth).toBe(m(24_300_000));
    expect(r.wealth.investmentValue).toBe(m(3_000_000));
    expect(r.wealth.totalSavings).toBe(m(5_000_000));
    expect(r.netWorthHistory.at(-1)!.date).toBe("2026-02-28");
    expect(r.flow.income).toBe(m(8_000_000));
    expect(r.flow.expense).toBe(m(500_000));
    // periode sebelumnya (4 Jan - 31 Jan): tidak ada pemasukan -> saving rate null
    expect(r.previous).toEqual({ start: "2026-01-04", end: "2026-01-31" });
    expect(r.flow.previous).toEqual({ income: m(0), expense: m(0), net: m(0), savingRate: null });
  });

  it("rentang sebelum ada saldo: kekayaan nol dan riwayat kosong", async () => {
    const r = await getDashboard(S.userId, custom("2025-06-01", "2025-06-30"));
    expect(r.wealth).toEqual({
      totalAssets: m(0),
      totalLiabilities: m(0),
      netWorth: m(0),
      totalSavings: m(0),
      investmentValue: m(0),
      portfolioValue: m(0),
      debtPayable: m(0),
      debtReceivable: m(0),
    });
    expect(r.allocation).toEqual([]);
    expect(r.netWorthHistory).toEqual([]);
    expect(r.flow.savingRate).toBeNull();
  });

  it("granularitas mingguan: bucket mulai Senin, bucket pertama sebelum from, bucket kosong ada", async () => {
    const r = await getDashboard(S.userId, custom("2026-03-01", "2026-05-31"));
    expect(r.granularity).toBe("week");
    expect(r.incomeExpense).toHaveLength(14);
    expect(r.incomeExpense[0]!.bucket).toBe("2026-02-23"); // 1 Mar = Minggu
    for (const p of r.incomeExpense) expect(new Date(`${p.bucket}T00:00:00Z`).getUTCDay()).toBe(1);
    const by = Object.fromEntries(r.incomeExpense.map((p) => [p.bucket, p]));
    expect(by["2026-02-23"]).toMatchObject({ income: m(9_000_000), expense: m(0) });
    expect(by["2026-03-02"]).toMatchObject({ income: m(1_000_000), expense: m(950_000) });
    expect(by["2026-03-09"]).toMatchObject({ income: m(0), expense: m(252_500) });
    expect(by["2026-03-16"]).toMatchObject({ income: m(0), expense: m(600_000) });
    expect(by["2026-05-25"]).toMatchObject({ income: m(0), expense: m(0) });
    expect(r.flow.income).toBe(m(10_000_000));
    expect(r.flow.expense).toBe(m(1_802_500));
    // periode sebelumnya: 29 Nov 2025 - 28 Feb 2026 (92 hari), pembanding bulanan
    expect(r.previous).toEqual({ start: "2025-11-29", end: "2026-02-28" });
    expect(r.flow.previous.income).toBe(m(8_000_000));
    expect(r.flow.previous.expense).toBe(m(500_000));
  });

  it("granularitas bulanan untuk rentang >92 hari", async () => {
    const r = await getDashboard(S.userId, custom("2026-01-01", "2026-06-30"));
    expect(r.granularity).toBe("month");
    expect(r.incomeExpense.map((p) => p.bucket)).toEqual([
      "2026-01-01",
      "2026-02-01",
      "2026-03-01",
      "2026-04-01",
      "2026-05-01",
      "2026-06-01",
    ]);
    expect(r.incomeExpense[1]).toMatchObject({ income: m(8_000_000), expense: m(500_000) });
    expect(r.incomeExpense[2]).toMatchObject({ income: m(10_000_000), expense: m(1_802_500) });
    expect(r.incomeExpense[3]).toMatchObject({ income: m(0), expense: m(0) });
    expect(r.flow.income).toBe(m(18_000_000));
    expect(r.flow.expense).toBe(m(2_302_500));
    expect(r.monthlyCashFlow.at(-1)!.bucket).toBe("2026-06-01");
  });
});

// ---------------------------------------------------------------------------
// Preset periode (bergantung pada today(); data dibuat relatif terhadap hari ini)
// ---------------------------------------------------------------------------
describe("preset periode", () => {
  const T = today();
  let userId = "";
  const rows: { date: string; kind: "INCOME" | "EXPENSE"; amount: number }[] = [];

  beforeAll(async () => {
    userId = await makeUser("preset");
    users.push(userId);
    const acc = (await mkAccount(userId, "BCA", { opening: "1000000", openingDate: "2020-01-01" })).id;
    const gaji = await catId(userId, "Gaji");
    const bensin = await catId(userId, "Bensin", "Transportasi");
    const put = async (kind: "INCOME" | "EXPENSE", amount: number, date: string) => {
      await mkTx(userId, { type: kind, accountId: acc, categoryId: kind === "INCOME" ? gaji : bensin, amount: String(amount), date });
      rows.push({ date, kind, amount });
    };
    await put("INCOME", 1_000_000, T);
    await put("EXPENSE", 200_000, T);
    await put("EXPENSE", 10_000, addDays(T, -1));
    await put("EXPENSE", 30_000, addDays(T, -7));
    await put("EXPENSE", 50_000, addDays(startOfMonth(addMonths(T, -1)), 14));
    await put("INCOME", 70_000, addYears(T, -1));
    await put("INCOME", 5_000, addDays(T, 400)); // masa depan
  });

  const inRange = (kind: string, a: string, b: string) =>
    sum(rows.filter((r) => r.kind === kind && r.date >= a && r.date <= b).map((r) => r.amount));

  // Untuk menghindari flaky di sekitar tengah malam WIB: abaikan bila tanggal berganti saat test jalan.
  const cases: [string, string, string, string, string][] = [
    ["today", T, T, addDays(T, -1), addDays(T, -1)],
    ["this_week", startOfWeek(T), endOfWeek(T), addDays(startOfWeek(T), -7), addDays(endOfWeek(T), -7)],
    ["this_month", startOfMonth(T), endOfMonth(T), startOfMonth(addMonths(T, -1)), endOfMonth(addMonths(T, -1))],
    ["this_year", startOfYear(T), endOfYear(T), startOfYear(addYears(T, -1)), endOfYear(addYears(T, -1))],
  ];

  it.each(cases)("%s: rentang, pembanding, dan angka", async (period, s, e, ps, pe) => {
    const r = await getDashboard(userId, q({ period }));
    if (today() !== T) return; // tengah malam terlewati
    expect(r.range).toEqual({ start: s, end: e });
    // periode berjalan (akhir > hari ini): pembanding dipotong ke jumlah hari yang sama
    const cutEnd = e > T && s <= T ? addDays(ps as DateOnly, diffInDays(s as DateOnly, T)) : pe;
    const pEnd = cutEnd < pe ? cutEnd : pe;
    expect(r.previous).toEqual({ start: ps, end: pEnd });
    expect(r.previousTruncated).toBe(pEnd < pe);
    expect(r.flow.income).toBe(m(inRange("INCOME", s, e)));
    expect(r.flow.expense).toBe(m(inRange("EXPENSE", s, e)));
    expect(r.flow.previous.income).toBe(m(inRange("INCOME", ps, pEnd)));
    expect(r.flow.previous.expense).toBe(m(inRange("EXPENSE", ps, pEnd)));
    // kekayaan per hari ini: saldo awal + semua transaksi s.d. hari ini (yang masa depan tidak masuk)
    const bal = 1_000_000 + sum(rows.filter((x) => x.date <= T).map((x) => (x.kind === "INCOME" ? x.amount : -x.amount)));
    expect(r.asOf).toBe(T);
    expect(r.wealth.netWorth).toBe(m(bal));
    expect(r.wealth.totalAssets).toBe(m(bal));
    expect(r.wealth.totalLiabilities).toBe(m(0));
  });

  it("granularitas preset: today/this_week/this_month = day, this_year = month", async () => {
    expect((await getDashboard(userId, q({ period: "today" }))).granularity).toBe("day");
    expect((await getDashboard(userId, q({ period: "this_week" }))).incomeExpense).toHaveLength(7);
    expect((await getDashboard(userId, q({ period: "this_month" }))).granularity).toBe("day");
    const y = await getDashboard(userId, q({ period: "this_year" }));
    expect(y.granularity).toBe("month");
    expect(y.incomeExpense).toHaveLength(12);
  });
});

// ---------------------------------------------------------------------------
// expenseByCategory: lipat "Lainnya", kategori nol/negatif
// ---------------------------------------------------------------------------
describe("expenseByCategory", () => {
  it("lebih dari 6 kategori: top 5 + 'Lainnya (n kategori)'", async () => {
    const userId = await makeUser("cat");
    users.push(userId);
    const acc = (await mkAccount(userId, "BCA", { opening: "100000000", openingDate: "2026-01-01" })).id;
    const spec: [string, string | undefined, number][] = [
      ["Belanja", undefined, 700],
      ["Kesehatan", undefined, 600],
      ["Pendidikan", undefined, 500],
      ["Hiburan", undefined, 400],
      ["Tempat Tinggal", undefined, 300],
      ["Asuransi", undefined, 200],
      ["Pengeluaran Lainnya", undefined, 100],
    ];
    for (const [name, parent, amt] of spec) {
      await mkTx(userId, { type: "EXPENSE", accountId: acc, categoryId: await catId(userId, name, parent), amount: String(amt), date: "2026-03-10" });
    }
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    expect(r.expenseByCategory.map((c) => c.name)).toEqual([
      "Belanja",
      "Kesehatan",
      "Pendidikan",
      "Hiburan",
      "Tempat Tinggal",
      "Lainnya (2 kategori)",
    ]);
    const last = r.expenseByCategory.at(-1)!;
    expect(last.amount).toBe(m(300));
    expect(last.categoryId).toBeNull();
    expect(last.share).toBeCloseTo(300 / 2800, 10);
    expect(sum(r.expenseByCategory.map((c) => c.share))).toBeCloseTo(1, 10);
    expect(r.flow.expense).toBe(m(2800));
  });

  it("kategori dengan total nol atau negatif (refund penuh/lebih) tidak ditampilkan", async () => {
    const userId = await makeUser("cat0");
    users.push(userId);
    const acc = (await mkAccount(userId, "BCA", { opening: "1000000", openingDate: "2026-01-01" })).id;
    const hiburan = await catId(userId, "Hiburan");
    const kesehatan = await catId(userId, "Kesehatan");
    const belanja = await catId(userId, "Belanja");
    const ex = (categoryId: string, amount: string, isRefund = false) =>
      mkTx(userId, { type: "EXPENSE", accountId: acc, categoryId, amount, date: "2026-03-10", isRefund });
    await ex(hiburan, "100");
    await ex(hiburan, "100", true); // total nol
    await ex(kesehatan, "50");
    await ex(kesehatan, "80", true); // total negatif (-30)
    await ex(belanja, "400");
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    expect(r.expenseByCategory.map((c) => c.name)).toEqual(["Belanja"]);
    expect(r.expenseByCategory[0]!.share).toBeCloseTo(1, 10);
    // total pengeluaran tetap memakai semua entry (400 + 0 - 30)
    expect(r.flow.expense).toBe(m(370));
  });

  it("tanpa pengeluaran: daftar kosong", async () => {
    const userId = await makeUser("cat-none");
    users.push(userId);
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    expect(r.expenseByCategory).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Kurs (fx_rates milik user: pakai kode XTS & XTX; ikut terhapus bersama user)
// ---------------------------------------------------------------------------
describe("konversi kurs", () => {
  it("memilih kurs terakhir pada/sebelum tanggal; sebelum kurs pertama dipakai kurs paling awal", async () => {
    const userId = await makeUser("fx");
    users.push(userId);
    await db.fxRate.createMany({
      data: [
        { userId, baseCurrency: FX_CCY, quoteCurrency: "IDR", rate: "10", asOfDate: new Date("2026-01-01T00:00:00Z") },
        { userId, baseCurrency: FX_CCY, quoteCurrency: "IDR", rate: "20", asOfDate: new Date("2026-02-15T00:00:00Z") },
        { userId, baseCurrency: FX_CCY, quoteCurrency: "IDR", rate: "30", asOfDate: new Date("2026-03-20T00:00:00Z") },
      ],
    });
    const idr = (await mkAccount(userId, "BCA", { opening: "1000", openingDate: "2025-12-31" })).id;
    const usd = (await mkAccount(userId, "Dompet XTS", { currency: FX_CCY, opening: "100", openingDate: "2025-12-31" })).id;
    const gaji = await catId(userId, "Gaji");
    const hiburan = await catId(userId, "Hiburan");
    // Rabu 10 Feb 2026 (bucket Senin 9 Feb, kurs 10) ; Rabu 25 Mar 2026 (bucket 23 Mar, kurs 30)
    await mkTx(userId, { type: "INCOME", accountId: usd, categoryId: gaji, amount: "50", date: "2026-02-10" });
    await mkTx(userId, { type: "EXPENSE", accountId: usd, categoryId: hiburan, amount: "10", date: "2026-03-25" });
    // Minggu 15 Feb 2026: bucket Senin 9 Feb (kurs 10) tetapi tanggal transaksi memakai kurs 20
    await mkTx(userId, { type: "INCOME", accountId: usd, categoryId: gaji, amount: "5", date: "2026-02-15" });

    const r = await getDashboard(userId, custom("2026-02-01", "2026-03-31"));
    expect(r.granularity).toBe("week");
    const by = Object.fromEntries(r.incomeExpense.map((p) => [p.bucket, p]));
    expect(by["2026-02-09"]!.income).toBe(m(600)); // 50 x 10 + 5 x 20 (kurs per tanggal transaksi)
    expect(by["2026-03-23"]!.expense).toBe(m(300)); // 10 x 30
    expect(r.flow.income).toBe(m(600));
    expect(r.flow.expense).toBe(m(300));
    expect(r.monthlyCashFlow.at(-2)!.income).toBe(m(600)); // Feb, konsisten dengan arus kas periode
    // kategori memakai kurs di akhir periode (31 Mar -> 30)
    expect(r.expenseByCategory).toHaveLength(1);
    expect(r.expenseByCategory[0]!.amount).toBe(m(300));
    // kekayaan 31 Mar: 1000 + 145 x 30 (kurs pada tanggal posisi)
    expect(r.wealth.totalAssets).toBe(m(1000 + 145 * 30));
    expect(r.allocation.find((a) => a.type === "BANK")!.amount).toBe(m(1000 + 145 * 30));
    // riwayat: 31 Des (sebelum kurs pertama -> kurs 10), 31 Jan (10), 28 Feb (150 x 20), 31 Mar (140 x 30)
    expect(r.netWorthHistory.map((p) => [p.date, p.netWorth])).toEqual([
      ["2025-12-31", m(1000 + 100 * 10)],
      ["2026-01-31", m(1000 + 100 * 10)],
      ["2026-02-28", m(1000 + 155 * 20)],
      ["2026-03-31", m(1000 + 145 * 30)],
    ]);
    expect(r.missingRates).toEqual([]);
    expect(idr).toBeTruthy();
  });

  it("mata uang tanpa kurs sama sekali: dilaporkan di missingRates dan nilainya tidak dihitung", async () => {
    const userId = await makeUser("fx-miss");
    users.push(userId);
    await mkAccount(userId, "BCA", { opening: "1000", openingDate: "2026-01-01" });
    const xtx = (await mkAccount(userId, "Dompet XTX", { currency: "XTX", opening: "500", openingDate: "2026-01-01" })).id;
    const gaji = await catId(userId, "Gaji");
    await mkTx(userId, { type: "INCOME", accountId: xtx, categoryId: gaji, amount: "70", date: "2026-03-05" });
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    expect(r.missingRates).toEqual(["XTX"]);
    expect(r.wealth.totalAssets).toBe(m(1000));
    expect(r.flow.income).toBe(m(0));
  });
});

// ---------------------------------------------------------------------------
// User kosong
// ---------------------------------------------------------------------------
describe("user tanpa akun/transaksi", () => {
  it("mengembalikan nol, saving rate null, array kosong tanpa error", async () => {
    const userId = await makeUser("empty");
    users.push(userId);
    for (const query of [q({ period: "this_month" }), q({ period: "this_year" }), q({ period: "today" }), custom("2026-03-01", "2026-03-31")]) {
      const r = await getDashboard(userId, query, { includeRecent: true });
      expect(r.wealth).toEqual({
        totalAssets: m(0),
        totalLiabilities: m(0),
        netWorth: m(0),
        totalSavings: m(0),
        investmentValue: m(0),
        portfolioValue: m(0),
        debtPayable: m(0),
        debtReceivable: m(0),
      });
      expect(r.flow).toMatchObject({ income: m(0), expense: m(0), net: m(0), savingRate: null });
      expect(r.flow.previous).toEqual({ income: m(0), expense: m(0), net: m(0), savingRate: null });
      expect(r.expenseByCategory).toEqual([]);
      expect(r.allocation).toEqual([]);
      expect(r.netWorthHistory).toEqual([]);
      expect(r.recent).toEqual([]);
      expect(r.missingRates).toEqual([]);
      expect(r.monthlyCashFlow).toHaveLength(12);
      expect(r.monthlyCashFlow.every((p) => p.income === m(0) && p.expense === m(0))).toBe(true);
      expect(r.incomeExpense.length).toBeGreaterThan(0);
    }
  });

  it("saving rate negatif saat pengeluaran > pemasukan; null bila hanya pengeluaran", async () => {
    const userId = await makeUser("rate");
    users.push(userId);
    const acc = (await mkAccount(userId, "BCA", { opening: "1000000", openingDate: "2026-01-01" })).id;
    const gaji = await catId(userId, "Gaji");
    const belanja = await catId(userId, "Belanja");
    await mkTx(userId, { type: "EXPENSE", accountId: acc, categoryId: belanja, amount: "300", date: "2026-02-10" });
    await mkTx(userId, { type: "INCOME", accountId: acc, categoryId: gaji, amount: "100", date: "2026-03-10" });
    await mkTx(userId, { type: "EXPENSE", accountId: acc, categoryId: belanja, amount: "150", date: "2026-03-11" });
    const march = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    expect(march.flow.net).toBe(m(-50));
    expect(march.flow.savingRate).toBeCloseTo(-0.5, 10);
    const feb = await getDashboard(userId, custom("2026-02-01", "2026-02-28"));
    expect(feb.flow.income).toBe(m(0));
    expect(feb.flow.expense).toBe(m(300));
    expect(feb.flow.savingRate).toBeNull();
  });

  it("transaksi terbaru: hanya milik sendiri, user lain tidak bocor", async () => {
    const a = await makeUser("iso-a");
    const b = await makeUser("iso-b");
    users.push(a, b);
    const accA = (await mkAccount(a, "A", { opening: "1000", openingDate: "2026-01-01" })).id;
    const accB = (await mkAccount(b, "B", { opening: "9999", openingDate: "2026-01-01" })).id;
    await mkTx(b, { type: "EXPENSE", accountId: accB, categoryId: await catId(b, "Belanja"), amount: "123", date: "2026-03-10" });
    await mkTx(a, { type: "EXPENSE", accountId: accA, categoryId: await catId(a, "Belanja"), amount: "7", date: "2026-03-10" });
    const r = await getDashboard(a, custom("2026-03-01", "2026-03-31"), { includeRecent: true });
    expect(r.flow.expense).toBe(m(7));
    expect(r.wealth.netWorth).toBe(m(993));
    const ids = (await db.transaction.findMany({ where: { userId: b }, select: { id: true } })).map((t) => t.id);
    expect(r.recent!.some((t) => ids.includes(t.id))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Transaksi terbaru: batas 8
// ---------------------------------------------------------------------------
describe("transaksi terbaru", () => {
  it("10 transaksi -> 8 terbaru, terurut turun", async () => {
    const userId = await makeUser("recent");
    users.push(userId);
    const acc = (await mkAccount(userId, "BCA")).id;
    const cat = await catId(userId, "Belanja");
    for (let i = 1; i <= 10; i++) {
      await mkTx(userId, { type: "EXPENSE", accountId: acc, categoryId: cat, amount: String(i), date: `2026-03-${String(i).padStart(2, "0")}` });
    }
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"), { includeRecent: true });
    expect(r.recent!.map((t) => t.date)).toEqual(["2026-03-10", "2026-03-09", "2026-03-08", "2026-03-07", "2026-03-06", "2026-03-05", "2026-03-04", "2026-03-03"]);
  });
});

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
describe("GET /api/v1/dashboard", () => {
  const A = {} as TestAccount;
  const B = {} as TestAccount;
  let tokenA = "";
  let tokenWriteOnly = "";
  let tokenReadBoth = "";
  const url = "/api/v1/dashboard?period=custom&from=2026-03-01&to=2026-03-31";

  beforeAll(async () => {
    Object.assign(A, await createAccount("dasha"));
    Object.assign(B, await createAccount("dashb"));
    accountsToDelete.push(A.userId, B.userId);
    const acc = (await mkAccount(A.userId, "BCA", { opening: "1000000", openingDate: "2026-01-01" })).id;
    await mkTx(A.userId, { type: "INCOME", accountId: acc, categoryId: await catId(A.userId, "Gaji"), amount: "5000000", date: "2026-03-02" });
    await mkTx(A.userId, { type: "EXPENSE", accountId: acc, categoryId: await catId(A.userId, "Belanja"), amount: "250000", date: "2026-03-03" });
    tokenA = (await createToken(A.cookie, { scopes: ["reports:read"] })).token;
    tokenWriteOnly = (await createToken(A.cookie, { scopes: ["transactions:write"] })).token;
    tokenReadBoth = (await createToken(A.cookie, { scopes: ["reports:read", "transactions:read"] })).token;
    expect(tokenReadBoth).not.toBe("");
    expect(tokenA).not.toBe("");
    expect(tokenWriteOnly).not.toBe("");
  });

  it("401 tanpa autentikasi", async () => {
    const r = await call(dashboardRoute.GET, url);
    expect(r.status).toBe(401);
  });

  it("200 dengan sesi; bentuk respons lengkap", async () => {
    const r = await call(dashboardRoute.GET, url, { cookie: A.cookie });
    expect(r.status).toBe(200);
    expect(r.data.flow.income).toBe(m(5_000_000));
    expect(r.data.flow.expense).toBe(m(250_000));
    expect(r.data.flow.net).toBe(m(4_750_000));
    expect(r.data.wealth.netWorth).toBe(m(5_750_000));
    expect(r.data.previousTruncated).toBe(false);
    expect(r.data.recent).toHaveLength(3); // saldo awal + pemasukan + pengeluaran
    for (const k of ["incomeExpense", "monthlyCashFlow", "expenseByCategory", "allocation", "netWorthHistory", "recent", "missingRates"]) {
      expect(Array.isArray(r.data[k]), k).toBe(true);
    }
    expect(r.data.monthlyCashFlow).toHaveLength(12);
  });

  it("token dengan scope reports:read diizinkan", async () => {
    const r = await call(dashboardRoute.GET, url, { bearer: tokenA });
    expect(r.status).toBe(200);
    expect(r.data.flow.income).toBe(m(5_000_000));
    // reports:read saja = hanya angka agregat, tanpa detail transaksi
    expect(r.data).not.toHaveProperty("recent");
    expect(r.text).not.toContain('"recent"');
  });

  it("token reports:read + transactions:read menerima recent", async () => {
    const r = await call(dashboardRoute.GET, url, { bearer: tokenReadBoth });
    expect(r.status).toBe(200);
    expect(r.data.recent).toHaveLength(3);
  });

  it("token hanya transactions:write -> 403", async () => {
    const r = await call(dashboardRoute.GET, url, { bearer: tokenWriteOnly });
    expect(r.status).toBe(403);
  });

  it("token palsu -> 401", async () => {
    const r = await call(dashboardRoute.GET, url, { bearer: "fin_tokenpalsu" });
    expect(r.status).toBe(401);
  });

  it.each([
    ["period tidak dikenal", "?period=kuartal"],
    ["custom tanpa from/to", "?period=custom"],
    ["custom tanpa to", "?period=custom&from=2026-03-01"],
    ["from setelah to", "?period=custom&from=2026-03-31&to=2026-03-01"],
    ["rentang > 10 tahun", "?period=custom&from=2010-01-01&to=2026-01-01"],
    ["tanggal tidak valid", "?period=custom&from=2026-02-30&to=2026-03-01"],
    ["format tanggal salah", "?period=custom&from=1-3-2026&to=2026-03-01"],
  ])("422: %s", async (_label, qs) => {
    const r = await call(dashboardRoute.GET, `/api/v1/dashboard${qs}`, { cookie: A.cookie });
    expect(r.status).toBe(422);
  });

  it("tanpa query memakai default this_month", async () => {
    const r = await call(dashboardRoute.GET, "/api/v1/dashboard", { cookie: A.cookie });
    expect(r.status).toBe(200);
    expect(r.data.period).toBe("this_month");
  });

  it("isolasi user: B tidak melihat angka A", async () => {
    const r = await call(dashboardRoute.GET, url, { cookie: B.cookie });
    expect(r.status).toBe(200);
    expect(r.data.flow.income).toBe(m(0));
    expect(r.data.flow.expense).toBe(m(0));
    expect(r.data.wealth.netWorth).toBe(m(0));
    expect(r.data.recent).toEqual([]);
    expect(r.data.expenseByCategory).toEqual([]);
    expect(r.data.flow.savingRate).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Utang & piutang di kekayaan (Tahap 7)
// ---------------------------------------------------------------------------
describe("kekayaan dengan utang & piutang", () => {
  const debtOf = (userId: string, raw: Record<string, unknown>) =>
    createDebt(userId, createDebtSchema.parse({ kind: "PAYABLE", counterparty: "KTA", startDate: "2026-02-10", ...raw }));

  async function userWithBank(label: string) {
    const userId = await makeUser(label);
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "1000000", openingDate: "2025-12-31" })).id;
    return { userId, bank };
  }

  it("sisa utang menambah liabilitas dan piutang menambah aset; titik riwayat sebelum startDate = 0", async () => {
    const { userId, bank } = await userWithBank("dbt-w");
    const kta = await debtOf(userId, { principal: "400000" });
    await debtOf(userId, { kind: "RECEIVABLE", counterparty: "Budi", principal: "150000", startDate: "2026-03-01" });
    await addDebtPayment(
      userId,
      kta.id,
      debtPaymentSchema.parse({ accountId: bank, paymentDate: "2026-03-05", principalAmount: "100000" }),
    );

    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    expect(r.wealth.debtPayable).toBe(m(300_000));
    expect(r.wealth.debtReceivable).toBe(m(150_000));
    expect(r.wealth.totalLiabilities).toBe(m(300_000));
    expect(r.wealth.totalAssets).toBe(m(900_000 + 150_000)); // kas 1jt − 100rb pembayaran pokok + piutang
    expect(r.wealth.netWorth).toBe(m(900_000 + 150_000 - 300_000));
    // Piutang bukan akun: tidak masuk grafik alokasi.
    expect(r.allocation.reduce((s, a) => s + Number(a.amount), 0)).toBe(900_000);

    const by = Object.fromEntries(r.netWorthHistory.map((p) => [p.date, p]));
    expect(by["2026-01-31"]!.liabilities).toBe(m(0)); // sebelum startDate utang
    expect(by["2026-01-31"]!.netWorth).toBe(m(1_000_000));
    expect(by["2026-02-28"]!.liabilities).toBe(m(400_000)); // utang berjalan, belum ada pembayaran
    expect(by["2026-02-28"]!.assets).toBe(m(1_000_000)); // piutang baru mulai 1 Mar
    expect(by["2026-03-31"]!.liabilities).toBe(m(300_000));
    expect(by["2026-03-31"]!.assets).toBe(m(900_000 + 150_000));
    // Titik terakhir riwayat = angka kartu kekayaan.
    expect(r.netWorthHistory.at(-1)!.netWorth).toBe(r.wealth.netWorth);

    // Rentang yang berakhir sebelum utang dimulai: tidak ada utang.
    const early = await getDashboard(userId, custom("2026-01-01", "2026-01-31"));
    expect(early.wealth.debtPayable).toBe(m(0));
    expect(early.wealth.totalLiabilities).toBe(m(0));
  });

  it("utang dihapusbukukan (WRITTEN_OFF) dikeluarkan dari kekayaan dan seluruh riwayat", async () => {
    const { userId } = await userWithBank("dbt-wo");
    const a = await debtOf(userId, { principal: "400000" });
    const b = await debtOf(userId, { kind: "RECEIVABLE", counterparty: "Budi", principal: "50000" });
    await setDebtStatus(userId, a.id, { status: "WRITTEN_OFF" });
    await setDebtStatus(userId, b.id, { status: "WRITTEN_OFF" });
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    expect(r.wealth.totalLiabilities).toBe(m(0));
    expect(r.wealth.debtReceivable).toBe(m(0));
    expect(r.wealth.netWorth).toBe(m(1_000_000));
    expect(r.netWorthHistory.every((p) => p.liabilities === m(0) && p.assets === m(1_000_000))).toBe(true);
  });

  it("utang bermata uang asing dikonversi dengan kurs pada tanggal titik; tanpa kurs masuk missingRates", async () => {
    const { userId } = await userWithBank("dbt-fx");
    await db.fxRate.createMany({
      data: [
        { userId, baseCurrency: "XTD", quoteCurrency: "IDR", rate: "10", asOfDate: new Date("2026-01-01T00:00:00Z") },
        { userId, baseCurrency: "XTD", quoteCurrency: "IDR", rate: "20", asOfDate: new Date("2026-03-01T00:00:00Z") },
      ],
    });
    await debtOf(userId, { principal: "100", currency: "XTD" });
    await debtOf(userId, { counterparty: "Tanpa kurs", principal: "70", currency: "XTX" });
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    const by = Object.fromEntries(r.netWorthHistory.map((p) => [p.date, p]));
    expect(by["2026-02-28"]!.liabilities).toBe(m(100 * 10));
    expect(by["2026-03-31"]!.liabilities).toBe(m(100 * 20));
    expect(r.wealth.debtPayable).toBe(m(2000));
    expect(r.missingRates).toContain("XTX");
    expect(r.missingRates).not.toContain("XTD");
  });
});

// ---------------------------------------------------------------------------
// Investasi: nilai pasar portofolio dalam kekayaan, alokasi, dan riwayat
// ---------------------------------------------------------------------------
describe("integrasi investasi", () => {
  async function inv(label: string, opts: { rdnOpening?: string; rdnCurrency?: string } = {}) {
    const userId = await makeUser(label);
    users.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "10000000", openingDate: "2026-01-01" })).id;
    const rdn = (
      await mkAccount(userId, "RDN", {
        type: "INVESTMENT",
        currency: opts.rdnCurrency,
        opening: opts.rdnOpening,
        openingDate: "2026-01-01",
      })
    ).id;
    return { userId, bank, rdn };
  }
  const asset = (userId: string, accountId: string, raw: Record<string, unknown> = {}) =>
    createInvestment(userId, createInvestmentSchema.parse({ accountId, assetClass: "ID_STOCK", symbol: "bbca", name: "BBCA", ...raw }));
  const trade = (userId: string, id: string, raw: Record<string, unknown>) =>
    addInvestmentTransaction(userId, id, investmentTxSchema.parse(raw));
  const price = (userId: string, id: string, date: string, p: string) =>
    upsertAssetPrice(userId, id, priceSchema.parse({ date, price: p }));

  it("total aset = saldo + nilai pasar; investmentValue = kas + portofolio; net worth tetap saat BUY di harga beli", async () => {
    const { userId, rdn } = await inv("inv-wealth", { rdnOpening: "20000000" });
    const a = await asset(userId, rdn);
    await trade(userId, a.id, { type: "BUY", date: "2026-02-10", quantity: "100", price: "9000" });
    const r0 = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    // tanpa harga manual: harga transaksi terakhir (9000) -> net worth sama dengan sebelum BUY
    expect(r0.wealth.portfolioValue).toBe(m(900_000));
    expect(r0.wealth.netWorth).toBe(m(30_000_000));

    await price(userId, a.id, "2026-03-15", "10000");
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    // kas: bank 10.000.000 + RDN 19.100.000; portofolio 100 x 10.000
    expect(r.wealth.portfolioValue).toBe(m(1_000_000));
    expect(r.wealth.totalAssets).toBe(m(30_100_000));
    expect(r.wealth.netWorth).toBe(m(30_100_000));
    expect(r.wealth.investmentValue).toBe(m(20_100_000));
    expect(r.wealth.totalLiabilities).toBe(m(0));
    // riwayat: Jan (belum ada BUY) dan Feb (harga transaksi) sama-sama 30.000.000
    const by = Object.fromEntries(r.netWorthHistory.map((p) => [p.date, p.netWorth]));
    expect(by["2026-01-31"]).toBe(m(30_000_000));
    expect(by["2026-02-28"]).toBe(m(30_000_000));
    expect(by["2026-03-31"]).toBe(m(30_100_000));
  });

  it("BUY dengan fee menurunkan net worth sebesar fee saja", async () => {
    const { userId, rdn } = await inv("inv-fee", { rdnOpening: "20000000" });
    const a = await asset(userId, rdn);
    await trade(userId, a.id, { type: "BUY", date: "2026-02-10", quantity: "100", price: "9000", fee: "1500" });
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    expect(r.wealth.netWorth).toBe(m(30_000_000 - 1_500));
  });

  it("alokasi: slice jenis akun (kas RDN) + slice per kelas aset; porsi menjumlah ke 1", async () => {
    const { userId, rdn } = await inv("inv-alloc", { rdnOpening: "20000000" });
    const a = await asset(userId, rdn);
    await trade(userId, a.id, { type: "BUY", date: "2026-02-10", quantity: "100", price: "9000" });
    const c = await asset(userId, rdn, { assetClass: "CRYPTO", symbol: "btc", name: "Bitcoin" });
    await trade(userId, c.id, { type: "BUY", date: "2026-02-11", quantity: "0.5", price: "200000" });
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    // RDN: 20.000.000 - 900.000 - 100.000 = 19.000.000
    expect(r.allocation.map((x) => [x.group, x.type, x.amount])).toEqual([
      ["account", "INVESTMENT", m(19_000_000)],
      ["account", "BANK", m(10_000_000)],
      ["asset", "ID_STOCK", m(900_000)],
      ["asset", "CRYPTO", m(100_000)],
    ]);
    expect(sum(r.allocation.map((x) => x.share))).toBeCloseTo(1, 10);
    expect(r.allocation[0]!.share).toBeCloseTo(19_000_000 / 30_000_000, 10);
  });

  it("riwayat per titik memakai kuantitas, split, dan harga pada tanggal titik", async () => {
    const { userId, rdn } = await inv("inv-hist");
    const a = await asset(userId, rdn);
    await trade(userId, a.id, { type: "BUY", date: "2026-01-10", quantity: "100", price: "9000", withCashFlow: false });
    await price(userId, a.id, "2026-01-20", "9500"); // sebelum split
    await trade(userId, a.id, { type: "SPLIT", date: "2026-02-20", ratio: "5" });
    await price(userId, a.id, "2026-03-10", "2000"); // sesudah split
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    const by = Object.fromEntries(r.netWorthHistory.map((p) => [p.date, p]));
    const bank = 10_000_000;
    expect(by["2026-01-31"]!.assets).toBe(m(bank + 100 * 9500));
    // sesudah split: 500 lembar, harga 9500 disesuaikan menjadi 1900
    expect(by["2026-02-28"]!.assets).toBe(m(bank + 500 * 1900));
    expect(by["2026-03-31"]!.assets).toBe(m(bank + 500 * 2000));
    expect(r.wealth.portfolioValue).toBe(m(1_000_000));
  });

  it("aset mata uang asing memakai kurs pada tanggal titik; tanpa kurs masuk missingRates", async () => {
    const usd = await inv("inv-fx", { rdnCurrency: "XTD" });
    await db.fxRate.createMany({
      data: [
        { userId: usd.userId, baseCurrency: "XTD", quoteCurrency: "IDR", rate: "10", asOfDate: new Date("2026-01-01T00:00:00Z") },
        { userId: usd.userId, baseCurrency: "XTD", quoteCurrency: "IDR", rate: "20", asOfDate: new Date("2026-03-01T00:00:00Z") },
      ],
    });
    const xtd = await asset(usd.userId, usd.rdn, { assetClass: "US_STOCK", symbol: "aapl", name: "Apple" });
    await trade(usd.userId, xtd.id, { type: "BUY", date: "2026-01-10", quantity: "10", price: "100", withCashFlow: false });
    // akun & aset dalam mata uang tanpa kurs
    const xtx = await mkAccount(usd.userId, "RDN XTX", { type: "INVESTMENT", currency: "XTX" });
    const noRate = await asset(usd.userId, xtx.id, { assetClass: "US_STOCK", symbol: "zzz", name: "Tanpa kurs" });
    await trade(usd.userId, noRate.id, { type: "BUY", date: "2026-01-10", quantity: "1", price: "5", withCashFlow: false });

    const r = await getDashboard(usd.userId, custom("2026-03-01", "2026-03-31"));
    const by = Object.fromEntries(r.netWorthHistory.map((p) => [p.date, p.assets]));
    expect(by["2026-02-28"]).toBe(m(10_000_000 + 1000 * 10)); // kurs 10 pada 28 Feb
    expect(by["2026-03-31"]).toBe(m(10_000_000 + 1000 * 20)); // kurs 20 pada 31 Mar
    expect(r.wealth.portfolioValue).toBe(m(1000 * 20));
    expect(r.missingRates).toContain("XTX");
    expect(r.missingRates).not.toContain("XTD");
  });

  it("akun investasi includeInNetWorth=false: kas dan portofolionya dikeluarkan", async () => {
    const { userId, rdn } = await inv("inv-excl", { rdnOpening: "20000000" });
    const a = await asset(userId, rdn);
    await trade(userId, a.id, { type: "BUY", date: "2026-02-10", quantity: "100", price: "9000" });
    await db.account.update({ where: { id: rdn }, data: { includeInNetWorth: false } });
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    expect(r.wealth.portfolioValue).toBe(m(0));
    expect(r.wealth.investmentValue).toBe(m(0));
    expect(r.wealth.totalAssets).toBe(m(10_000_000));
    expect(r.allocation.map((x) => x.type)).toEqual(["BANK"]);
  });

  it("arus kas: dividen = pemasukan; BUY dan SELL bukan pemasukan maupun pengeluaran", async () => {
    const { userId, rdn } = await inv("inv-flow", { rdnOpening: "20000000" });
    const a = await asset(userId, rdn);
    await trade(userId, a.id, { type: "BUY", date: "2026-03-02", quantity: "100", price: "9000", fee: "1000" });
    await trade(userId, a.id, { type: "SELL", date: "2026-03-05", quantity: "50", price: "10000", fee: "500", tax: "500" });
    await trade(userId, a.id, { type: "DIVIDEND", date: "2026-03-10", grossAmount: "100000", tax: "10000" });
    const r = await getDashboard(userId, custom("2026-03-01", "2026-03-31"));
    expect(r.flow.income).toBe(m(90_000));
    expect(r.flow.expense).toBe(m(0));
    expect(r.flow.net).toBe(m(90_000));
  });
});
