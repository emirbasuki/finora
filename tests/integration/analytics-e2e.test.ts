import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as categoriesRoute from "@/app/api/v1/reports/categories/route";
import * as excelRoute from "@/app/api/v1/reports/excel/route";
import * as monthlyRoute from "@/app/api/v1/reports/monthly/route";
import * as netWorthPqRoute from "@/app/api/v1/reports/net-worth/route";
import type { DateOnly, YearMonth } from "@/lib/dates";
import { createAccountSchema } from "@/server/modules/accounts/accounts.schema";
import { createAccount as createAccountSvc } from "@/server/modules/accounts/accounts.service";
import { getAnalytics, getNetWorthHistory } from "@/server/modules/analytics/analytics.service";
import { METRIC_DEFINITIONS } from "@/server/modules/analytics/analytics.formulas";
import { createDebtSchema, debtPaymentSchema } from "@/server/modules/debts/debts.schema";
import { addDebtPayment, createDebt } from "@/server/modules/debts/debts.service";
import { evaluateInsightNotifications, getAnalyticsWithInsights } from "@/server/modules/insights/insights.service";
import { createInvestmentSchema, investmentTxSchema, priceSchema } from "@/server/modules/investments/investments.schema";
import { addInvestmentTransaction, createInvestment, upsertAssetPrice } from "@/server/modules/investments/investments.service";
import { createAccount, createToken, deleteAccount, noParams, req, type TestAccount } from "../support/auth-helpers";
import { call, catId, db, makeUser, mkAccount, mkTx, removeUsers } from "../support/finance";

/**
 * Uji ujung-ke-ujung Tahap 9. SEMUA angka yang diharapkan ditulis sebagai literal hasil hitungan tangan
 * (bukan dihitung ulang dengan helper/rumus service). Skenario sekali pakai untuk satu user:
 *
 *  Rekening (pembukaan 2025-10-01): BCA 20.000.000 (likuid) | Tabungan 0 (likuid) | RDN 5.000.000 (INVESTMENT, tidak likuid)
 *  | Dompet USD 100 USD (likuid) | Brankas 3.000.000 (BANK, TIDAK likuid) | Arsip 1.000.000 (diarsipkan, tetap bersaldo).
 *  Kurs USD: 15.000 sejak 2025-01-01, 16.000 sejak 2026-06-01.
 *  Tiap bulan 2025-11 .. 2026-11 (13 bulan): gaji 20.000.000 (tgl 5), makan 4.000.000 (tgl 10), bensin 4.000.000 (tgl 15).
 *  Pengecualian: 2026-11 makan 5.200.000 (tepat 130% dari rata-rata 4.000.000) dan bensin 5.199.999 (1 rupiah di bawah 130%).
 *  2026-01-15 transfer BCA -> Brankas 10.000.000 | 2026-02-10 beli 100 BBCA @ 9.000 (harga 10.000 mulai 2026-11-30)
 *  2026-03-20 belanja laptop 30.000.000 (defisit Maret) | 2026-05-20 dan 2026-11-20 gaji USD 50 (kurs saat itu 15.000 / 16.000)
 *  Utang KTA 5.000.000 (mulai 2026-08-01): 2026-10-10 pokok 1.000.000 + bunga 100.000; 2026-12-02 pokok 500.000.
 *  Piutang Budi 2.000.000 (mulai 2026-09-01): 2026-11-10 pokok 500.000 + bunga 50.000.
 *  Oktober 2026: belanja 500.000 + refund 100.000 (10-12/13), transfer 2.000.000 + biaya 2.500 (10-20),
 *  penyesuaian +50.000 (10-21), hiburan 200.000 tepat di akhir bulan (10-31).
 *  Desember 2026 (hari ini 14 Des): gaji 20.000.000 (5), makan 4.000.000 (10), hiburan 500.000 (12), belanja 300.000 (tepat hari ini).
 */

const NOW = "2026-12-14" as DateOnly;
const ym = (v: string) => v as YearMonth;
const m = (n: number) => n.toFixed(4);
const accountsToDelete: string[] = [];
const extraUsers: string[] = [];
const A = {} as TestAccount;
let tokenReports = "";
let tokenReportsTx = "";
const ids: Record<string, string> = {};
let makanRootId = "";
let bensinRootId = "";

type Pt = [date: string, assets: number, liabilities: number, portfolio: number, payable: number, receivable: number];
/** Kekayaan akhir bulan (Des 2026 = hari ini 14 Des), hitungan tangan per rekening. */
const NW: Pt[] = [
  ["2025-11-30", 42_500_000, 0, 0, 0, 0],
  ["2025-12-31", 54_500_000, 0, 0, 0, 0],
  ["2026-01-31", 66_500_000, 0, 0, 0, 0],
  ["2026-02-28", 78_500_000, 0, 900_000, 0, 0],
  ["2026-03-31", 60_500_000, 0, 900_000, 0, 0],
  ["2026-04-30", 72_500_000, 0, 900_000, 0, 0],
  ["2026-05-31", 85_250_000, 0, 900_000, 0, 0], // USD 150 x 15.000
  ["2026-06-30", 97_400_000, 0, 900_000, 0, 0], // USD 150 x 16.000 (kurs berganti 1 Juni)
  ["2026-07-31", 109_400_000, 0, 900_000, 0, 0],
  ["2026-08-31", 121_400_000, 5_000_000, 900_000, 5_000_000, 0],
  ["2026-09-30", 135_400_000, 5_000_000, 900_000, 5_000_000, 2_000_000],
  ["2026-10-31", 145_747_500, 4_000_000, 900_000, 4_000_000, 2_000_000],
  ["2026-11-30", 156_297_501, 4_000_000, 1_000_000, 4_000_000, 1_500_000], // harga 10.000 berlaku tepat 30 Nov
  ["2026-12-14", 170_997_501, 3_500_000, 1_000_000, 3_500_000, 1_500_000],
];
const NW_OCT_2025: Pt = ["2025-10-31", 30_500_000, 0, 0, 0, 0];

/** Arus kas per bulan: [bulan, pemasukan, pengeluaran]. */
const FLOW: [string, number, number][] = [
  ["2025-11", 20_000_000, 8_000_000],
  ["2025-12", 20_000_000, 8_000_000],
  ["2026-01", 20_000_000, 8_000_000],
  ["2026-02", 20_000_000, 8_000_000],
  ["2026-03", 20_000_000, 38_000_000],
  ["2026-04", 20_000_000, 8_000_000],
  ["2026-05", 20_750_000, 8_000_000], // 50 USD x 15.000 = 750.000 (kurs tanggal transaksi, bukan kurs hari ini)
  ["2026-06", 20_000_000, 8_000_000],
  ["2026-07", 20_000_000, 8_000_000],
  ["2026-08", 20_000_000, 8_000_000],
  ["2026-09", 20_000_000, 8_000_000],
  ["2026-10", 20_000_000, 8_702_500], // 8.000.000 + belanja 400.000 + hiburan 200.000 + bunga 100.000 + biaya 2.500
  ["2026-11", 20_850_000, 10_399_999], // 20.000.000 + 800.000 (50 USD x 16.000) + 50.000 bunga piutang
  ["2026-12", 20_000_000, 4_800_000],
];
const TOTAL_INCOME = 281_600_000;
const TOTAL_EXPENSE = 141_902_499;

async function archiveAndFx(userId: string) {
  await db.fxRate.createMany({
    data: [
      { userId, baseCurrency: "USD", quoteCurrency: "IDR", rate: "15000", asOfDate: new Date("2025-01-01T00:00:00Z") },
      { userId, baseCurrency: "USD", quoteCurrency: "IDR", rate: "16000", asOfDate: new Date("2026-06-01T00:00:00Z") },
    ],
  });
}

beforeAll(async () => {
  Object.assign(A, await createAccount("e2e"));
  accountsToDelete.push(A.userId);
  const userId = A.userId;
  await archiveAndFx(userId);

  const mk = async (key: string, name: string, type: "BANK" | "SAVINGS" | "INVESTMENT", opening: string, extra: Record<string, unknown> = {}) => {
    const acc = await createAccountSvc(
      userId,
      createAccountSchema.parse({ name, type, openingBalance: opening, openingDate: "2025-10-01", ...extra }),
    );
    ids[key] = acc.id;
  };
  await mk("BCA", "BCA", "BANK", "20000000");
  await mk("TAB", "Tabungan", "SAVINGS", "0");
  await mk("RDN", "RDN", "INVESTMENT", "5000000");
  await mk("USD", "Dompet USD", "BANK", "100", { currency: "USD" });
  await mk("BRK", "Brankas", "BANK", "3000000", { isLiquid: false });
  await mk("ARS", "Arsip", "BANK", "1000000");
  await db.account.update({ where: { id: ids.ARS }, data: { archivedAt: new Date() } });

  const gaji = await catId(userId, "Gaji");
  const makan = await catId(userId, "Makan di Luar", "Makanan & Minuman");
  const bensin = await catId(userId, "Bensin", "Transportasi");
  const belanja = await catId(userId, "Belanja");
  const hiburan = await catId(userId, "Hiburan");
  makanRootId = await catId(userId, "Makanan & Minuman");
  bensinRootId = await catId(userId, "Transportasi");

  const income = (acc: string, amount: string, date: string) =>
    mkTx(userId, { type: "INCOME", accountId: ids[acc], categoryId: gaji, amount, date });
  const expense = (categoryId: string, amount: string, date: string, extra: Record<string, unknown> = {}) =>
    mkTx(userId, { type: "EXPENSE", accountId: ids.BCA, categoryId, amount, date, ...extra });

  for (const [mo] of FLOW.slice(0, 13)) {
    await income("BCA", "20000000", `${mo}-05`);
    await expense(makan, mo === "2026-11" ? "5200000" : "4000000", `${mo}-10`);
    await expense(bensin, mo === "2026-11" ? "5199999" : "4000000", `${mo}-15`);
  }
  await mkTx(userId, { type: "TRANSFER", fromAccountId: ids.BCA, toAccountId: ids.BRK, amount: "10000000", date: "2026-01-15" });
  await expense(belanja, "30000000", "2026-03-20");
  await income("USD", "50", "2026-05-20");
  await income("USD", "50", "2026-11-20");
  await expense(belanja, "500000", "2026-10-12");
  await expense(belanja, "100000", "2026-10-13", { isRefund: true });
  await mkTx(userId, { type: "TRANSFER", fromAccountId: ids.BCA, toAccountId: ids.TAB, amount: "2000000", fee: "2500", date: "2026-10-20" });
  await mkTx(userId, { type: "ADJUSTMENT", accountId: ids.BCA, amount: "50000", date: "2026-10-21" });
  await expense(hiburan, "200000", "2026-10-31");
  await income("BCA", "20000000", "2026-12-05");
  await expense(makan, "4000000", "2026-12-10");
  await expense(hiburan, "500000", "2026-12-12");
  await expense(belanja, "300000", "2026-12-14");

  const kta = await createDebt(userId, createDebtSchema.parse({ kind: "PAYABLE", counterparty: "KTA", principal: "5000000", startDate: "2026-08-01" }));
  await addDebtPayment(
    userId,
    kta.id,
    debtPaymentSchema.parse({ accountId: ids.BCA, paymentDate: "2026-10-10", principalAmount: "1000000", interestAmount: "100000" }),
  );
  await addDebtPayment(userId, kta.id, debtPaymentSchema.parse({ accountId: ids.BCA, paymentDate: "2026-12-02", principalAmount: "500000" }));
  const piutang = await createDebt(userId, createDebtSchema.parse({ kind: "RECEIVABLE", counterparty: "Budi", principal: "2000000", startDate: "2026-09-01" }));
  await addDebtPayment(
    userId,
    piutang.id,
    debtPaymentSchema.parse({ accountId: ids.BCA, paymentDate: "2026-11-10", principalAmount: "500000", interestAmount: "50000" }),
  );
  const bbca = await createInvestment(userId, createInvestmentSchema.parse({ accountId: ids.RDN, assetClass: "ID_STOCK", symbol: "bbca", name: "BBCA" }));
  await addInvestmentTransaction(userId, bbca.id, investmentTxSchema.parse({ type: "BUY", date: "2026-02-10", quantity: "100", price: "9000" }));
  await upsertAssetPrice(userId, bbca.id, priceSchema.parse({ date: "2026-11-30", price: "10000" }));

  tokenReports = (await createToken(A.cookie, { scopes: ["reports:read"] })).token;
  tokenReportsTx = (await createToken(A.cookie, { scopes: ["reports:read", "transactions:read"] })).token;
}, 180_000);

afterAll(async () => {
  vi.useRealTimers();
  await removeUsers(extraUsers);
  for (const id of accountsToDelete) await deleteAccount(id);
  await db.$disconnect();
});

// ---------------------------------------------------------------------------
// Bulan berjalan (R = Des 2026, hari ini 14 Des)
// ---------------------------------------------------------------------------
describe("e2e R = Desember 2026 (berjalan)", () => {
  it("jendela dan lima metrik: nilai, status, rumus, input (hitungan tangan)", async () => {
    const a = await getAnalytics(A.userId, { now: NOW });
    expect(a.window).toEqual({ months: ["2026-09", "2026-10", "2026-11"], start: "2026-09-01", end: "2026-11-30", n: 3, lastFullMonth: "2026-11" });
    expect(a.asOf).toBe("2026-12-14");
    expect(a.missingRates).toEqual([]);
    const [sr, ef, dta, ds, inv] = a.health;

    // Pemasukan W = 20.000.000 + 20.000.000 + 20.850.000 = 60.850.000; pengeluaran W = 8.000.000 + 8.702.500 + 10.399.999 = 27.102.499
    expect(sr).toMatchObject({ key: "savingRate", value: "0.554601", status: "good", unit: "ratio" });
    expect(sr!.inputs).toEqual([
      { label: "Pemasukan", value: "60850000.0000", kind: "money" },
      { label: "Pengeluaran", value: "27102499.0000", kind: "money" },
      { label: "Arus kas bersih", value: "33747501.0000", kind: "money" },
      { label: "Jumlah bulan", value: "3", kind: "count" },
    ]);

    // Saldo likuid = BCA + Tabungan + USD 200 x 16.000 + Arsip(diarsipkan) = 151.397.501 (Brankas & RDN tidak likuid)
    expect(ef).toMatchObject({ key: "emergencyFund", value: "16.76", status: "good", unit: "months" });
    expect(ef!.inputs.map((i) => [i.label, i.value])).toEqual([
      ["Saldo akun likuid", "151397501.0000"],
      ["Rata-rata pengeluaran per bulan", "9034166.3333"],
      ["Target (bulan)", "6.00"],
      ["Kekurangan dari target", "0.0000"],
      ["Jumlah bulan", "3"],
    ]);

    // Liabilitas 3.500.000 / aset 170.997.501
    expect(dta).toMatchObject({ key: "debtToAsset", value: "0.020468", status: "good" });
    expect(dta!.inputs.map((i) => i.value)).toEqual(["3500000.0000", "170997501.0000"]);

    // Cicilan W = pokok 1.000.000 + bunga 100.000 (Okt); pembayaran Des (di luar W) dan piutang tidak ikut
    expect(ds).toMatchObject({ key: "debtService", value: "0.018077", status: "good" });
    expect(ds!.inputs.map((i) => i.value)).toEqual(["1100000.0000", "60850000.0000"]);

    // Investasi = kas RDN 4.100.000 + portofolio 1.000.000 = 5.100.000
    expect(inv).toMatchObject({ key: "investmentShare", value: "0.029825", status: "info" });
    expect(inv!.inputs.map((i) => i.value)).toEqual(["5100000.0000", "170997501.0000"]);

    // Setiap metrik menampilkan rumusnya (kriteria selesai)
    for (const h of a.health) {
      expect(h.formula, h.key).toBe(METRIC_DEFINITIONS[h.key].formula);
      expect(h.formula.length, h.key).toBeGreaterThan(10);
    }
    expect(ef!.thresholds).toBe("Baik ≥ 6 bulan · Cukup ≥ 3 bulan · Perlu perhatian < 3 bulan");
  });

  it("kekayaan hari ini (entry tepat di tanggal titik ikut, akun arsip ikut)", async () => {
    const a = await getAnalytics(A.userId, { now: NOW });
    expect(a.wealth).toEqual({
      totalAssets: m(170_997_501),
      totalLiabilities: m(3_500_000),
      netWorth: m(167_497_501),
      investmentValue: m(5_100_000),
      portfolioValue: m(1_000_000),
      debtPayable: m(3_500_000),
      debtReceivable: m(1_500_000),
      liquidBalance: m(151_397_501),
    });
  });

  it("MoM dipotong ke 14 hari, YoY dipotong, YTD vs YTD tahun lalu", async () => {
    const a = await getAnalytics(A.userId, { now: NOW });
    expect(a.mom.currentRange).toEqual({ start: "2026-12-01", end: "2026-12-14" });
    expect(a.mom.previousRange).toEqual({ start: "2026-11-01", end: "2026-11-14" });
    expect(a.mom.truncated).toBe(true);
    expect(a.mom.current).toEqual({ income: m(20_000_000), expense: m(4_800_000), net: m(15_200_000), savingRate: "0.760000" });
    // 1-14 Nov: gaji 20.000.000 + bunga piutang 50.000; makan 5.200.000 (bensin tgl 15 belum, gaji USD tgl 20 belum)
    expect(a.mom.previous).toEqual({ income: m(20_050_000), expense: m(5_200_000), net: m(14_850_000), savingRate: "0.740648" });
    expect(a.mom.income).toEqual({ current: m(20_000_000), previous: m(20_050_000), diff: m(-50_000), change: "-0.002494" });
    expect(a.mom.expense).toEqual({ current: m(4_800_000), previous: m(5_200_000), diff: m(-400_000), change: "-0.076923" });

    expect(a.yoy.previousRange).toEqual({ start: "2025-12-01", end: "2025-12-14" });
    expect(a.yoy.truncated).toBe(true);
    expect(a.yoy.previous).toMatchObject({ income: m(20_000_000), expense: m(4_000_000) }); // bensin 15 Des 2025 dipotong
    expect(a.yoy.expense.change).toBe("0.200000");

    expect(a.ytd.currentRange).toEqual({ start: "2026-01-01", end: "2026-12-14" });
    expect(a.ytd.previousRange).toEqual({ start: "2025-01-01", end: "2025-12-14" });
    expect(a.ytd.current).toMatchObject({ income: m(241_600_000), expense: m(125_902_499), savingRate: "0.478880" });
    expect(a.ytd.previous).toMatchObject({ income: m(40_000_000), expense: m(12_000_000), savingRate: "0.700000" });
    expect(a.ytd.income.change).toBe("5.040000");
    expect(a.ytd.expense.change).toBe("9.491875");
  });

  it("perbandingan kategori induk diurut |selisih MoM|, kategori satu sisi muncul dengan 0", async () => {
    const a = await getAnalytics(A.userId, { now: NOW });
    const row = (name: string) => a.categories.find((c) => c.name === name)!;
    expect(row("Makanan & Minuman")).toMatchObject({
      kind: "EXPENSE",
      current: m(4_000_000),
      previous: m(5_200_000),
      sameMonthLastYear: m(4_000_000),
      diffMoM: m(-1_200_000),
      changeMoM: "-0.230769",
      changeYoY: "0.000000",
    });
    expect(row("Hiburan")).toMatchObject({ current: m(500_000), previous: m(0), sameMonthLastYear: m(0), changeMoM: null, changeYoY: null });
    expect(row("Belanja")).toMatchObject({ current: m(300_000), previous: m(0), diffMoM: m(300_000) });
    expect(row("Gaji")).toMatchObject({ kind: "INCOME", current: m(20_000_000), previous: m(20_000_000), diffMoM: m(0), changeMoM: "0.000000" });
    // Transportasi tidak punya angka di tiga periode (bensin tgl 15) -> dibuang
    expect(a.categories.find((c) => c.name === "Transportasi")).toBeUndefined();
    expect(a.categories.slice(0, 3).map((c) => c.name)).toEqual(["Makanan & Minuman", "Hiburan", "Belanja"]);
  });

  it("tabel tahunan 2026 dan 2025 (12 bulan + total)", async () => {
    const a = await getAnalytics(A.userId, { now: NOW });
    expect(a.yearly.current.year).toBe(2026);
    expect(a.yearly.current.total).toEqual({ income: m(241_600_000), expense: m(125_902_499), net: m(115_697_501), savingRate: "0.478880" });
    expect(a.yearly.current.months[2]).toEqual({ month: "2026-03", income: m(20_000_000), expense: m(38_000_000), net: m(-18_000_000), savingRate: "-0.900000" });
    expect(a.yearly.current.months[4]).toMatchObject({ month: "2026-05", income: m(20_750_000) });
    expect(a.yearly.current.months[10]).toEqual({ month: "2026-11", income: m(20_850_000), expense: m(10_399_999), net: m(10_450_001), savingRate: "0.501199" });
    expect(a.yearly.previous.year).toBe(2025);
    expect(a.yearly.previous.total).toEqual({ income: m(40_000_000), expense: m(16_000_000), net: m(24_000_000), savingRate: "0.600000" });
    expect(a.yearly.previous.months[0]).toEqual({ month: "2025-01", income: m(0), expense: m(0), net: m(0), savingRate: null });
  });

  it("insight: lonjakan tepat 130% muncul, 1 rupiah di bawah 130% tidak; tanpa defisit", async () => {
    const a = await getAnalyticsWithInsights(A.userId, { now: NOW });
    const spikes = a.insights.filter((i) => i.ruleId === "category-spike");
    // Makan: 5.200.000 = 130% x rata-rata 4.000.000 (Agu-Okt), selisih 1.200.000 >= 5% x 20.283.333 = 1.014.167
    expect(spikes.map((i) => i.key)).toEqual([`category-spike:${makanRootId}:2026-11`]);
    expect(spikes[0]!.severity).toBe("warning");
    expect(spikes[0]!.facts).toEqual([
      { label: "Bulan ini", value: "5200000.0000", kind: "money" },
      { label: "Rata-rata sebelumnya", value: "4000000.0000", kind: "money" },
      { label: "Selisih", value: "1200000.0000", kind: "money" },
      { label: "Rasio", value: "1.300000", kind: "ratio" },
    ]);
    // Bensin: 5.199.999 / 4.000.000 = 129,99997% -> di bawah ambang
    expect(a.insights.some((i) => i.key.includes(bensinRootId))).toBe(false);
    expect(a.insights.some((i) => i.ruleId === "monthly-deficit")).toBe(false); // net Nov = +10.450.001
    expect(a.insights[0]!.severity).toBe("warning");
  });

  it("notifikasi insight dari job: lonjakan Nov terkirim sekali (idempoten), bensin tidak", async () => {
    expect(await evaluateInsightNotifications(A.userId, { today: NOW })).toBe(1);
    expect(await evaluateInsightNotifications(A.userId, { today: NOW })).toBe(0);
    const rows = await db.notification.findMany({ where: { userId: A.userId, type: "INSIGHT" } });
    expect(rows.map((r) => r.dedupeKey)).toEqual([`insight:category-spike:${makanRootId}:2026-11`]);
  });
});

// ---------------------------------------------------------------------------
// Bulan referensi di masa lalu
// ---------------------------------------------------------------------------
describe("e2e bulan referensi di masa lalu", () => {
  it("R = Maret 2026: defisit, saving rate tepat 10% (cukup), dana darurat perlu perhatian, tanpa pemotongan", async () => {
    const a = await getAnalytics(A.userId, { month: ym("2026-03"), now: NOW });
    expect(a.running).toBe(false);
    expect(a.asOf).toBe("2026-03-31");
    expect(a.window).toMatchObject({ months: ["2026-01", "2026-02", "2026-03"], start: "2026-01-01", end: "2026-03-31", n: 3 });
    // W: pemasukan 60.000.000, pengeluaran 8 + 8 + 38 = 54.000.000 -> 10,0000% (batas "cukup")
    expect(a.health[0]).toMatchObject({ value: "0.100000", status: "fair" });
    // Likuid per 31 Mar = 42.500.000; rata-rata pengeluaran 18.000.000 -> 2,36 bulan < 3
    expect(a.health[1]).toMatchObject({ value: "2.36", status: "attention" });
    expect(a.health[1]!.inputs.find((i) => i.label === "Kekurangan dari target")!.value).toBe("65500000.0000"); // 6 x 18.000.000 - 42.500.000
    expect(a.health[2]).toMatchObject({ value: "0.000000", status: "good" }); // tanpa utang
    expect(a.health[3]).toMatchObject({ value: "0.000000", status: "good" });
    expect(a.health[4]).toMatchObject({ value: "0.082645", status: "info" }); // 5.000.000 / 60.500.000
    expect(a.wealth.netWorth).toBe(m(60_500_000));

    expect(a.mom.truncated).toBe(false);
    expect(a.mom.current).toEqual({ income: m(20_000_000), expense: m(38_000_000), net: m(-18_000_000), savingRate: "-0.900000" });
    expect(a.mom.expense).toEqual({ current: m(38_000_000), previous: m(8_000_000), diff: m(30_000_000), change: "3.750000" });
    expect(a.yoy.previous).toEqual({ income: m(0), expense: m(0), net: m(0), savingRate: null });
    expect(a.yoy.expense.change).toBeNull();
    expect(a.yoy.savingRate).toEqual({ current: "-0.900000", previous: null, diff: null, change: null });
    expect(a.ytd.current).toMatchObject({ income: m(60_000_000), expense: m(54_000_000) });
    expect(a.categories[0]).toMatchObject({ name: "Belanja", current: m(30_000_000), previous: m(0), diffMoM: m(30_000_000), changeMoM: null });
  });

  it("insight monthly-deficit untuk Maret 2026; lonjakan tidak muncul untuk kategori tanpa riwayat", async () => {
    const a = await getAnalyticsWithInsights(A.userId, { month: ym("2026-03"), now: NOW });
    const deficit = a.insights.find((i) => i.ruleId === "monthly-deficit")!;
    expect(deficit.key).toBe("monthly-deficit:2026-03");
    expect(deficit.severity).toBe("warning");
    expect(deficit.facts).toEqual([
      { label: "Pemasukan", value: "20000000.0000", kind: "money" },
      { label: "Pengeluaran", value: "38000000.0000", kind: "money" },
      { label: "Arus kas bersih", value: "-18000000.0000", kind: "money" },
    ]);
    expect(a.insights.some((i) => i.ruleId === "category-spike")).toBe(false); // Belanja 30 jt: tanpa riwayat -> dilewati
    // Urutan: warning dulu, lalu dampak terbesar. Dana darurat (kekurangan 65,5 jt) berdampak lebih besar dari defisit (18 jt).
    const warnings = a.insights.filter((i) => i.severity === "warning").map((i) => i.ruleId);
    // net-worth-trend ikut: net worth turun dari 78,5 jt (28 Feb) ke 60,5 jt (31 Mar) = -22,9%.
    expect(warnings).toEqual(["emergency-fund", "monthly-deficit", "net-worth-trend"]);
    expect(a.insights.slice(0, 3).every((i) => i.severity === "warning")).toBe(true);
  });

  it("notifikasi insight untuk 'hari ini' 10 April 2026: defisit Maret terkirim", async () => {
    const before = await db.notification.count({ where: { userId: A.userId, type: "INSIGHT" } });
    expect(await evaluateInsightNotifications(A.userId, { today: "2026-04-10" as DateOnly })).toBe(1);
    const keys = (await db.notification.findMany({ where: { userId: A.userId, type: "INSIGHT" } })).map((r) => r.dedupeKey);
    expect(keys).toContain("insight:monthly-deficit:2026-03");
    expect(keys).toHaveLength(before + 1);
  });

  it("R = Juni 2026: gaji USD Mei dikonversi dengan kurs tanggalnya (15.000), bukan kurs hari ini", async () => {
    const a = await getAnalytics(A.userId, { month: ym("2026-06"), now: NOW });
    expect(a.window).toMatchObject({ months: ["2026-04", "2026-05", "2026-06"], n: 3 });
    expect(a.mom.current).toMatchObject({ income: m(20_000_000), expense: m(8_000_000) });
    expect(a.mom.previous).toMatchObject({ income: m(20_750_000) }); // Mei: 20.000.000 + 50 x 15.000
    const gaji = a.categories.find((c) => c.name === "Gaji")!;
    expect(gaji).toMatchObject({ current: m(20_000_000), previous: m(20_750_000), diffMoM: m(-750_000), changeMoM: "-0.036145" });
    // W: 60.750.000 / 24.000.000 -> 0,604938; likuid 79.400.000 (USD 150 x 16.000) / 8.000.000 = 9,93 bulan
    expect(a.health[0]).toMatchObject({ value: "0.604938" });
    expect(a.health[1]).toMatchObject({ value: "9.93", status: "good" });
    expect(a.wealth.totalAssets).toBe(m(97_400_000));
  });
});

// ---------------------------------------------------------------------------
// R = Januari: YoY dan tabel tahunan lintas tahun (hari ini = 20 Jan 2027, data sampai 14 Des 2026)
// ---------------------------------------------------------------------------
describe("e2e R = Januari 2027 (berjalan, lintas tahun)", () => {
  const JAN_NOW = "2027-01-20" as DateOnly;

  it("jendela Okt-Des 2026, perbandingan dipotong ke 20 hari, YoY ke Januari 2026", async () => {
    const a = await getAnalytics(A.userId, { now: JAN_NOW });
    expect(a.month).toBe("2027-01");
    expect(a.window).toEqual({ months: ["2026-10", "2026-11", "2026-12"], start: "2026-10-01", end: "2026-12-31", n: 3, lastFullMonth: "2026-12" });
    // W: 20.000.000 + 20.850.000 + 20.000.000 = 60.850.000; 8.702.500 + 10.399.999 + 4.800.000 = 23.902.499
    expect(a.health[0]).toMatchObject({ value: "0.607190", status: "good" });
    expect(a.health[3]).toMatchObject({ value: "0.026294" }); // (1.100.000 + 500.000) / 60.850.000
    expect(a.health[3]!.inputs[0]!.value).toBe("1600000.0000");
    expect(a.health[1]).toMatchObject({ value: "19.00" }); // 151.397.501 / (23.902.499 / 3)

    expect(a.mom.currentRange).toEqual({ start: "2027-01-01", end: "2027-01-20" });
    expect(a.mom.previousRange).toEqual({ start: "2026-12-01", end: "2026-12-20" });
    expect(a.mom.truncated).toBe(true);
    expect(a.mom.previous).toMatchObject({ income: m(20_000_000), expense: m(4_800_000) });
    expect(a.mom.current).toEqual({ income: m(0), expense: m(0), net: m(0), savingRate: null });

    expect(a.yoy.previousRange).toEqual({ start: "2026-01-01", end: "2026-01-20" });
    expect(a.yoy.truncated).toBe(true);
    expect(a.yoy.previous).toMatchObject({ income: m(20_000_000), expense: m(8_000_000) });
    expect(a.yoy.income).toEqual({ current: m(0), previous: m(20_000_000), diff: m(-20_000_000), change: "-1.000000" });
    expect(a.ytd.currentRange).toEqual({ start: "2027-01-01", end: "2027-01-20" });
    expect(a.ytd.previousRange).toEqual({ start: "2026-01-01", end: "2026-01-20" });
  });

  it("tabel tahunan: 2027 kosong, 2026 penuh sebagai tahun pembanding", async () => {
    const a = await getAnalytics(A.userId, { now: JAN_NOW });
    expect(a.yearly.current.year).toBe(2027);
    expect(a.yearly.current.months.every((x) => x.income === m(0) && x.expense === m(0) && x.savingRate === null)).toBe(true);
    expect(a.yearly.previous.year).toBe(2026);
    expect(a.yearly.previous.total).toMatchObject({ income: m(241_600_000), expense: m(125_902_499) });
    expect(a.wealth.netWorth).toBe(m(167_497_501)); // tidak ada transaksi baru
  });

  it("R = Januari 2026 (masa lalu): MoM ke Desember 2025 penuh, YoY ke Januari 2025 kosong", async () => {
    const a = await getAnalytics(A.userId, { month: ym("2026-01"), now: NOW });
    expect(a.window).toMatchObject({ months: ["2025-11", "2025-12", "2026-01"], n: 3 });
    expect(a.mom.previousRange).toEqual({ start: "2025-12-01", end: "2025-12-31" });
    expect(a.mom.previous).toMatchObject({ income: m(20_000_000), expense: m(8_000_000) });
    expect(a.yoy.previousRange).toEqual({ start: "2025-01-01", end: "2025-01-31" });
    expect(a.yoy.previous.income).toBe(m(0));
    expect(a.ytd.previousRange).toEqual({ start: "2025-01-01", end: "2025-01-31" });
    expect(a.wealth.netWorth).toBe(m(66_500_000));
  });
});

// ---------------------------------------------------------------------------
// Riwayat net worth per titik
// ---------------------------------------------------------------------------
describe("e2e riwayat net worth", () => {
  it("1y: 12 titik, tiap kolom = hitungan tangan", async () => {
    const h = await getNetWorthHistory(A.userId, { range: "1y", now: NOW });
    const expected = NW.slice(2); // 2026-01-31 .. 2026-12-14
    expect(h.points).toHaveLength(12);
    expect(h.points).toEqual(
      expected.map(([date, assets, liabilities, portfolio, payable, receivable]) => ({
        date,
        assets: m(assets),
        liabilities: m(liabilities),
        netWorth: m(assets - liabilities),
        portfolioValue: m(portfolio),
        debtPayable: m(payable),
        debtReceivable: m(receivable),
      })),
    );
    // 30 Nov = 167.497.501 - 15.200.000 = 152.297.501; 31 Des 2025 = 54.500.000
    expect(h.summary.change1m).toEqual({ previousDate: "2026-11-30", previous: m(152_297_501), diff: m(15_200_000), change: "0.099805" });
    expect(h.summary.change12m).toEqual({ previousDate: "2025-12-31", previous: m(54_500_000), diff: m(112_997_501), change: "2.073349" });
    expect(h.summary.peak).toEqual({ date: "2026-12-14", netWorth: m(167_497_501) });
  });

  it("3y: bulan sebelum ada data dibuang; titik pertama 31 Okt 2025 = 30.500.000", async () => {
    const h = await getNetWorthHistory(A.userId, { range: "3y", now: NOW });
    expect(h.points).toHaveLength(15);
    expect(h.points[0]).toMatchObject({ date: NW_OCT_2025[0], assets: m(NW_OCT_2025[1]), netWorth: m(30_500_000) });
    expect(h.points.at(-1)!.netWorth).toBe(m(167_497_501));
  });
});

// ---------------------------------------------------------------------------
// Export Excel dan dataset Power Query (tanggal sistem dibekukan ke 14 Des 2026)
// ---------------------------------------------------------------------------
describe("e2e export Excel dan Power Query", () => {
  let wb: ExcelJS.Workbook;
  let pqMonthly: Record<string, string | null>[];

  async function download(path: string, actor: { cookie?: string; bearer?: string }) {
    const res = await (excelRoute.GET as unknown as (r: unknown, s: unknown) => Promise<Response>)(req(path, actor), noParams);
    expect(res.status).toBe(200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ArrayBuffer);
    return book;
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T05:00:00Z")); // 12:00 WIB
    wb = await download("/api/v1/reports/excel?from=2025-11&to=2026-12", { cookie: A.cookie });
    const r = await call(monthlyRoute.GET, "/api/v1/reports/monthly?from=2025-09&to=2026-12", { bearer: tokenReports });
    expect(r.status).toBe(200);
    pqMonthly = r.data.items;
  }, 120_000);

  afterAll(() => {
    vi.useRealTimers();
  });

  const sheetRows = (name: string) => {
    const ws = wb.getWorksheet(name)!;
    const out: ExcelJS.CellValue[][] = [];
    ws.eachRow((row, n) => n > 1 && out.push((row.values as ExcelJS.CellValue[]).slice(1)));
    return out;
  };
  const utc = (d: string) => new Date(`${d}T00:00:00Z`);
  const frac = (num: number, den: number) => Math.round((num / den) * 1e6) / 1e6;

  it("sheet Bulanan: 14 bulan, tiap sel = hitungan tangan", () => {
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Ringkasan", "Bulanan", "Kategori", "Net worth", "Transaksi"]);
    const rows = sheetRows("Bulanan");
    expect(rows).toHaveLength(14);
    rows.forEach((row, i) => {
      const [mo, inc, exp] = FLOW[i]!;
      const [, assets, liabilities] = NW[i]!;
      expect(row[0], mo).toEqual(utc(`${mo}-01`));
      expect(row[1], `${mo} pemasukan`).toBe(inc);
      expect(row[2], `${mo} pengeluaran`).toBe(exp);
      expect(row[3], `${mo} arus kas`).toBe(inc - exp);
      expect(row[4] as number, `${mo} saving rate`).toBeCloseTo(frac(inc - exp, inc), 6);
      expect(row[5], `${mo} aset`).toBe(assets);
      expect(row[6], `${mo} liabilitas`).toBe(liabilities);
      expect(row[7], `${mo} net worth`).toBe(assets - liabilities);
    });
    expect(rows[4]![4] as number).toBeCloseTo(-0.9, 6); // Maret: defisit
    // Σ kolom = total manual
    expect(rows.reduce((s, r) => s + (r[1] as number), 0)).toBe(TOTAL_INCOME);
    expect(rows.reduce((s, r) => s + (r[2] as number), 0)).toBe(TOTAL_EXPENSE);
    const ws = wb.getWorksheet("Bulanan")!;
    expect(ws.getCell("E3").numFmt).toBe("0.0%");
    expect(ws.getCell("B3").numFmt).toBe("#,##0;-#,##0");
    expect(ws.getCell("A3").numFmt).toBe("[$-421]mmmm yyyy");
  });

  it("sheet Kategori: total per kategori induk dan penjumlahan = sheet Bulanan", () => {
    const ws = wb.getWorksheet("Kategori")!;
    const header = (ws.getRow(1).values as ExcelJS.CellValue[]).slice(1);
    expect(header).toHaveLength(2 + 14 + 1);
    expect(header.slice(2, 16)).toEqual(FLOW.map(([mo]) => utc(`${mo}-01`)));
    const rows = sheetRows("Kategori");
    const find = (kind: string, name: string) => rows.find((r) => r[0] === kind && r[1] === name)!;
    const total = (r: ExcelJS.CellValue[]) => r[16] as number;
    const perMonth = (r: ExcelJS.CellValue[]) => r.slice(2, 16) as number[];

    // Makan: 12 x 4.000.000 (Nov 2025-Okt 2026) + 5.200.000 (Nov 2026) + 4.000.000 (Des)
    expect(total(find("Pengeluaran", "Makanan & Minuman"))).toBe(57_200_000);
    expect(perMonth(find("Pengeluaran", "Makanan & Minuman"))[12]).toBe(5_200_000);
    expect(total(find("Pengeluaran", "Transportasi"))).toBe(53_199_999); // 12 x 4.000.000 + 5.199.999; Desember belum ada
    expect(perMonth(find("Pengeluaran", "Transportasi"))[13]).toBe(0);
    expect(total(find("Pengeluaran", "Belanja"))).toBe(30_700_000); // 30.000.000 + 500.000 - 100.000 (refund) + 300.000
    expect(perMonth(find("Pengeluaran", "Belanja"))[11]).toBe(400_000); // Okt
    expect(total(find("Pengeluaran", "Hiburan"))).toBe(700_000);
    // Gaji: 14 x 20.000.000 + 750.000 + 800.000
    expect(total(find("Pemasukan", "Gaji"))).toBe(281_550_000);
    expect(perMonth(find("Pemasukan", "Gaji"))[6]).toBe(20_750_000); // Mei: kurs 15.000
    expect(perMonth(find("Pemasukan", "Gaji"))[12]).toBe(20_800_000); // Nov: kurs 16.000

    const sumKind = (kind: string) => rows.filter((r) => r[0] === kind).reduce((s, r) => s + total(r), 0);
    expect(sumKind("Pengeluaran")).toBe(TOTAL_EXPENSE);
    expect(sumKind("Pemasukan")).toBe(TOTAL_INCOME);
    // per bulan: Σ kategori = sheet Bulanan
    const monthly = sheetRows("Bulanan");
    for (let i = 0; i < 14; i++) {
      const exp = rows.filter((r) => r[0] === "Pengeluaran").reduce((s, r) => s + perMonth(r)[i]!, 0);
      expect(exp, FLOW[i]![0]).toBe(monthly[i]![2]);
    }
  });

  it("sheet Net worth: 14 titik per tanggal (titik terakhir = hari ini) = hitungan tangan", () => {
    const rows = sheetRows("Net worth");
    expect(rows).toHaveLength(14);
    rows.forEach((row, i) => {
      const [date, assets, liabilities, portfolio, payable, receivable] = NW[i]!;
      expect(row, date).toEqual([utc(date), assets, liabilities, assets - liabilities, portfolio, payable, receivable]);
    });
    expect(wb.getWorksheet("Net worth")!.getCell("A2").numFmt).toBe("dd/mm/yyyy");
  });

  it("sheet Ringkasan: setiap metrik menampilkan rumus, nilai pecahan, status, input", () => {
    const ws = wb.getWorksheet("Ringkasan")!;
    const byLabel = new Map<string, ExcelJS.Row>();
    ws.eachRow((row) => {
      const label = row.getCell(1).value;
      if (typeof label === "string") byLabel.set(label, row);
    });
    const expected: [string, keyof typeof METRIC_DEFINITIONS, number, string][] = [
      ["Saving rate", "savingRate", 0.554601, "Baik"],
      ["Dana darurat", "emergencyFund", 16.76, "Baik"],
      ["Rasio utang terhadap aset", "debtToAsset", 0.020468, "Baik"],
      ["Rasio cicilan utang", "debtService", 0.018077, "Baik"],
      ["Porsi investasi", "investmentShare", 0.029825, "Informasi"],
    ];
    for (const [label, key, value, status] of expected) {
      const row = byLabel.get(label);
      expect(row, label).toBeDefined();
      expect(row!.getCell(2).value, `${label} nilai`).toBeCloseTo(value, 6);
      expect(row!.getCell(3).value, `${label} status`).toBe(status);
      expect(row!.getCell(4).value, `${label} rumus`).toBe(METRIC_DEFINITIONS[key].formula);
      expect(String(row!.getCell(5).value).length, `${label} input`).toBeGreaterThan(10);
    }
    expect(byLabel.get("Saving rate")!.getCell(2).numFmt).toBe("0.0%");
    expect(byLabel.get("Dana darurat")!.getCell(2).numFmt).toBe('0.00 "bulan"');
    expect(String(byLabel.get("Saving rate")!.getCell(5).value)).toContain("Pemasukan");
    // kekayaan akhir rentang
    expect(byLabel.get("Total aset")!.getCell(2).value).toBe(170_997_501);
    expect(byLabel.get("Net worth")!.getCell(2).value).toBe(167_497_501);
    expect(byLabel.get("Nilai portofolio investasi")!.getCell(2).value).toBe(1_000_000);
    expect(byLabel.get("Utang (hutang saya)")!.getCell(2).value).toBe(3_500_000);
    expect(byLabel.get("Piutang")!.getCell(2).value).toBe(1_500_000);
    // insight lonjakan ikut tampil
    const texts: string[] = [];
    ws.eachRow((row) => row.eachCell((c) => typeof c.value === "string" && texts.push(c.value)));
    expect(texts.some((t) => t.includes("melonjak"))).toBe(true);
  });

  it("sheet Transaksi: Σ INCOME/EXPENSE (mata uang dasar) = sheet Bulanan", () => {
    const rows = sheetRows("Transaksi");
    let income = 0;
    let expense = 0;
    for (const r of rows) {
      const base = r[8];
      if (typeof base !== "number") continue;
      if (r[1] === "INCOME") income += base;
      if (r[1] === "EXPENSE") expense -= base; // refund (+) mengurangi
    }
    expect(income).toBe(TOTAL_INCOME);
    expect(expense).toBe(TOTAL_EXPENSE);
    // entry gaji USD: jumlah 50 (USD), jumlah dasar 750.000 dan 800.000
    const usd = rows.filter((r) => r[6] === "USD");
    expect(usd.map((r) => [r[7], r[8]])).toEqual(expect.arrayContaining([[50, 750_000], [50, 800_000]]));
  });

  it("dataset Power Query monthly = sheet Bulanan (uang string 4 desimal, rasio string 6 desimal)", () => {
    expect(pqMonthly).toHaveLength(16); // 2025-09 .. 2026-12
    expect(pqMonthly[0]).toMatchObject({ month: "2025-09-01", income: "0.0000", expense: "0.0000", savingRate: null, assets: null, liabilities: null, netWorth: null });
    expect(pqMonthly[1]).toMatchObject({ month: "2025-10-01", income: "0.0000", assets: m(30_500_000), liabilities: m(0), netWorth: m(30_500_000) });
    const rows = sheetRows("Bulanan");
    rows.forEach((row, i) => {
      const item = pqMonthly[i + 2]!;
      expect(item.month, FLOW[i]![0]).toBe(`${FLOW[i]![0]}-01`);
      expect(Number(item.income)).toBe(row[1]);
      expect(Number(item.expense)).toBe(row[2]);
      expect(Number(item.net)).toBe(row[3]);
      expect(Number(item.savingRate)).toBeCloseTo(row[4] as number, 6);
      expect(Number(item.assets)).toBe(row[5]);
      expect(Number(item.liabilities)).toBe(row[6]);
      expect(Number(item.netWorth)).toBe(row[7]);
    });
    expect(pqMonthly[2]).toMatchObject({ income: "20000000.0000", expense: "8000000.0000", net: "12000000.0000", savingRate: "0.600000" });
    expect(pqMonthly.at(-1)).toMatchObject({ month: "2026-12-01", netWorth: "167497501.0000" });
  });

  it("dataset Power Query categories dan net-worth cocok dengan sheet-nya", async () => {
    const c = await call(categoriesRoute.GET, "/api/v1/reports/categories?from=2025-11&to=2026-12", { bearer: tokenReports });
    expect(c.status).toBe(200);
    const items = c.data.items as { month: string; kind: string; category: string; amount: string }[];
    const sum = (kind: string) => items.filter((i) => i.kind === kind).reduce((s, i) => s + Number(i.amount), 0);
    expect(sum("EXPENSE")).toBe(TOTAL_EXPENSE);
    expect(sum("INCOME")).toBe(TOTAL_INCOME);
    expect(items.find((i) => i.month === "2026-11-01" && i.category === "Makanan & Minuman")).toMatchObject({ kind: "EXPENSE", amount: "5200000.0000" });

    const nw = await call(netWorthPqRoute.GET, "/api/v1/reports/net-worth?range=1y", { bearer: tokenReports });
    expect(nw.status).toBe(200);
    expect(nw.data.items.map((p: { date: string; netWorth: string }) => [p.date, p.netWorth])).toEqual(
      NW.slice(2).map(([date, a, l]) => [date, m(a - l)]),
    );
  });

  it("token reports:read saja tidak mendapat sheet Transaksi; token + transactions:read mendapat", async () => {
    const only = await download("/api/v1/reports/excel?from=2026-10&to=2026-12", { bearer: tokenReports });
    expect(only.worksheets.map((w) => w.name)).toEqual(["Ringkasan", "Bulanan", "Kategori", "Net worth"]);
    const both = await download("/api/v1/reports/excel?from=2026-10&to=2026-12", { bearer: tokenReportsTx });
    expect(both.getWorksheet("Transaksi")).toBeDefined();
    // rentang yang lebih sempit: nilai sama dengan rentang lebar (Oktober = baris pertama)
    const oct = both.getWorksheet("Bulanan")!.getRow(2);
    expect([oct.getCell(2).value, oct.getCell(3).value, oct.getCell(8).value]).toEqual([20_000_000, 8_702_500, 141_747_500]);
  });
});

// ---------------------------------------------------------------------------
// Tahun kabisat, n < 3 di tengah jendela, akun arsip
// ---------------------------------------------------------------------------
describe("e2e tahun kabisat (2028) dan kasus tepi", () => {
  let userId = "";
  const leapNow = (d: string) => d as DateOnly;

  beforeAll(async () => {
    userId = await makeUser("e2e-leap");
    extraUsers.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "1000000", openingDate: "2027-01-01" })).id;
    const gaji = await catId(userId, "Gaji");
    const belanja = await catId(userId, "Belanja");
    const inc = (amount: string, date: string) => mkTx(userId, { type: "INCOME", accountId: bank, categoryId: gaji, amount, date });
    await inc("1000000", "2027-02-28");
    await inc("300000", "2027-03-01");
    await inc("2000000", "2028-01-10");
    await inc("3000000", "2028-02-28");
    await inc("700000", "2028-02-29"); // 29 Feb 2028 (kabisat)
    await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: belanja, amount: "500000", date: "2028-02-29" });
    await inc("100000", "2028-03-01");
  }, 60_000);

  it("Februari 2028 (selesai): akhir bulan 29, YoY ke Feb 2027 berakhir 28, entry 29 Feb dan 1 Mar tepat di batas", async () => {
    const a = await getAnalytics(userId, { month: ym("2028-02"), now: leapNow("2028-03-10") });
    expect(a.asOf).toBe("2028-02-29");
    expect(a.mom.currentRange).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(a.mom.current).toMatchObject({ income: m(3_700_000), expense: m(500_000), net: m(3_200_000) });
    expect(a.mom.previous.income).toBe(m(2_000_000));
    expect(a.yoy.previousRange).toEqual({ start: "2027-02-01", end: "2027-02-28" });
    expect(a.yoy.truncated).toBe(false);
    expect(a.yoy.previous.income).toBe(m(1_000_000)); // 1 Mar 2027 tidak ikut
    expect(a.ytd.previousRange).toEqual({ start: "2027-01-01", end: "2027-02-28" });
    expect(a.ytd.previous.income).toBe(m(1_000_000));
    // kekayaan 29 Feb: 1.000.000 + 1.000.000 + 300.000 + 2.000.000 + 3.000.000 + 700.000 - 500.000 = 7.500.000 (1 Mar 2028 belum)
    expect(a.wealth.netWorth).toBe(m(7_500_000));
    expect(a.yearly.current.months[1]).toMatchObject({ month: "2028-02", income: m(3_700_000), expense: m(500_000), savingRate: "0.864865" });
  });

  it("Februari 2028 berjalan pada 28 Feb: Januari dipotong ke 28 hari, YTD tahun lalu berakhir 28 Feb 2027", async () => {
    const a = await getAnalytics(userId, { month: ym("2028-02"), now: leapNow("2028-02-28") });
    expect(a.mom.currentRange).toEqual({ start: "2028-02-01", end: "2028-02-28" });
    expect(a.mom.previousRange).toEqual({ start: "2028-01-01", end: "2028-01-28" });
    expect(a.mom.truncated).toBe(true);
    expect(a.mom.current.income).toBe(m(3_000_000)); // 700.000 pada 29 Feb belum "terjadi"
    expect(a.ytd.previousRange).toEqual({ start: "2027-01-01", end: "2027-02-28" });
  });

  it("Februari 2028 berjalan pada 29 Feb (hari terakhir bulan): bulan dianggap lengkap, Januari penuh, YTD tahun lalu berakhir 28 Feb 2027", async () => {
    const a = await getAnalytics(userId, { month: ym("2028-02"), now: leapNow("2028-02-29") });
    expect(a.running).toBe(true);
    expect(a.mom.currentRange).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(a.mom.previousRange).toEqual({ start: "2028-01-01", end: "2028-01-31" });
    expect(a.mom.truncated).toBe(false);
    expect(a.yoy.previousRange).toEqual({ start: "2027-02-01", end: "2027-02-28" });
    expect(a.ytd.currentRange).toEqual({ start: "2028-01-01", end: "2028-02-29" });
    expect(a.ytd.previousRange).toEqual({ start: "2027-01-01", end: "2027-02-28" });
    expect(a.ytd.previous.income).toBe(m(1_000_000)); // 300.000 (1 Mar 2027) tidak boleh ikut
  });

  it("Maret 2028 berjalan pada 28 Maret: Februari dipotong ke 28 Feb sehingga entry 29 Feb tidak ikut", async () => {
    const a = await getAnalytics(userId, { month: ym("2028-03"), now: leapNow("2028-03-28") });
    expect(a.mom.previousRange).toEqual({ start: "2028-02-01", end: "2028-02-28" });
    expect(a.mom.truncated).toBe(true);
    expect(a.mom.previous).toMatchObject({ income: m(3_000_000), expense: m(0) }); // 700.000 & 500.000 pada 29 Feb dipotong
    expect(a.mom.current.income).toBe(m(100_000));
    expect(a.yoy.previousRange).toEqual({ start: "2027-03-01", end: "2027-03-28" });
    expect(a.yoy.previous.income).toBe(m(300_000));
  });

  it("Maret 2028 berjalan pada 29 Maret: Februari (29 hari) tidak lagi dipotong", async () => {
    const a = await getAnalytics(userId, { month: ym("2028-03"), now: leapNow("2028-03-29") });
    expect(a.mom.previousRange).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(a.mom.truncated).toBe(false);
    expect(a.mom.previous.income).toBe(m(3_700_000));
  });

  it("n = 2 di tengah jendela: R = Maret 2027 (data pertama Feb 2027), pengeluaran 0 -> dana darurat 'na'", async () => {
    const a = await getAnalytics(userId, { month: ym("2027-03"), now: leapNow("2028-03-10") });
    expect(a.window).toMatchObject({ months: ["2027-01", "2027-02", "2027-03"], n: 2 });
    expect(a.health[0]).toMatchObject({ value: "1.000000", status: "good" }); // 1.300.000 pemasukan, tanpa pengeluaran
    expect(a.health[0]!.inputs.at(-1)).toEqual({ label: "Jumlah bulan", value: "2", kind: "count" });
    expect(a.health[1]).toMatchObject({ value: null, status: "na" });
    expect(a.wealth.netWorth).toBe(m(2_300_000));
  });
});

// ---------------------------------------------------------------------------
// Transaksi bertanggal masa depan di bulan berjalan
// ---------------------------------------------------------------------------
describe("e2e transaksi bertanggal masa depan di bulan berjalan (hari ini 14 Des 2026)", () => {
  let userId = "";
  beforeAll(async () => {
    userId = await makeUser("e2e-future");
    extraUsers.push(userId);
    const bank = (await mkAccount(userId, "BCA", { opening: "1000000", openingDate: "2026-11-01" })).id;
    const gaji = await catId(userId, "Gaji");
    const belanja = await catId(userId, "Belanja");
    await mkTx(userId, { type: "INCOME", accountId: bank, categoryId: gaji, amount: "5000000", date: "2026-12-05" });
    await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: belanja, amount: "1000000", date: "2026-12-10" });
    await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: belanja, amount: "700000", date: "2026-12-20" }); // masa depan
  });

  it("MoM dan kekayaan mengabaikan entry 20 Des (belum terjadi)", async () => {
    const a = await getAnalytics(userId, { now: NOW });
    expect(a.mom.current).toMatchObject({ income: m(5_000_000), expense: m(1_000_000) });
    expect(a.wealth.netWorth).toBe(m(5_000_000)); // 1.000.000 + 5.000.000 - 1.000.000
  });

  // Regresi: entry bertanggal masa depan tidak dihitung di mana pun (tabel tahunan, sheet/dataset "Bulanan", kartu MoM).
  it("angka Desember di tabel tahunan = angka bulan berjalan di kartu MoM (konsisten untuk bulan yang sama)", async () => {
    const a = await getAnalytics(userId, { now: NOW });
    const dec = a.yearly.current.months[11]!;
    expect(dec.expense).toBe(a.mom.current.expense);
  });
});

describe("e2e user hanya punya saldo awal (tanpa transaksi arus kas)", () => {
  it("n = 0: saving rate, dana darurat, cicilan 'na'; rasio utang 0% dan porsi investasi dihitung dari aset", async () => {
    const userId = await makeUser("e2e-opening");
    extraUsers.push(userId);
    await mkAccount(userId, "BCA", { opening: "4000000", openingDate: "2026-11-01" });
    await mkAccount(userId, "RDN", { type: "INVESTMENT", opening: "1000000", openingDate: "2026-11-01" });
    const a = await getAnalyticsWithInsights(userId, { now: NOW });
    expect(a.hasData).toBe(true);
    expect(a.window.n).toBe(0);
    expect(a.wealth.netWorth).toBe(m(5_000_000));
    expect(a.health.map((h) => [h.key, h.value, h.status])).toEqual([
      ["savingRate", null, "na"],
      ["emergencyFund", null, "na"],
      ["debtToAsset", "0.000000", "good"],
      ["debtService", null, "na"],
      ["investmentShare", "0.200000", "info"],
    ]);
    expect(a.mom.current.savingRate).toBeNull();
    const h = await getNetWorthHistory(userId, { range: "1y", now: NOW });
    expect(h.points.map((p) => [p.date, p.netWorth])).toEqual([
      ["2026-11-30", m(5_000_000)],
      ["2026-12-14", m(5_000_000)],
    ]);
    expect(h.summary.change1m).toEqual({ previousDate: "2026-11-30", previous: m(5_000_000), diff: m(0), change: "0.000000" });
    expect(h.summary.change12m).toBeNull(); // belum ada titik 12 bulan lalu yang berdata
  });
});
