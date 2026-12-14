import { afterAll, describe, expect, it } from "vitest";
import * as txIdRoute from "@/app/api/v1/investments/[id]/transactions/[txId]/route";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";
import { dashboardQuery } from "@/server/modules/dashboard/dashboard.schema";
import { upsertFxRateSchema } from "@/server/modules/fx/fx.schema";
import { upsertFxRate } from "@/server/modules/fx/fx.service";
import { createInvestmentSchema, investmentTxSchema, priceSchema } from "@/server/modules/investments/investments.schema";
import {
  addInvestmentTransaction,
  createInvestment,
  deleteInvestmentTransaction,
  getInvestment,
  listPortfolio,
  updateInvestmentTransaction,
  upsertAssetPrice,
} from "@/server/modules/investments/investments.service";
import { createAccount, deleteAccount, type TestAccount } from "../support/auth-helpers";
import { catchError } from "../support/factories";
import { balance, call, d, db, makeUser, mkAccount, removeUsers } from "../support/finance";

/**
 * Skenario end-to-end Tahap 8. Semua angka harapan dihitung manual dari nol (tertulis di komentar),
 * bukan memakai helper service, lalu dicocokkan dengan ledger mentah (SQL ke transaction_entries).
 */

const users: string[] = [];
const accounts: string[] = [];
afterAll(async () => {
  await removeUsers(users);
  for (const id of accounts) await deleteAccount(id);
  await db.$disconnect();
});

const m = (n: number | string) => Number(n).toFixed(4);
const q = (n: number | string) => Number(n).toFixed(10);

async function world(label = "e2e", opening = "100000000") {
  const userId = await makeUser(label);
  users.push(userId);
  const rdn = (await mkAccount(userId, "RDN BCA Sekuritas", { type: "INVESTMENT", opening, openingDate: "2020-01-01" })).id;
  const bank = (await mkAccount(userId, "BCA", { opening: "5000000", openingDate: "2020-01-01" })).id;
  return { userId, rdn, bank };
}
type World = Awaited<ReturnType<typeof world>>;

const newAsset = (w: World, raw: Record<string, unknown> = {}) =>
  createInvestment(w.userId, createInvestmentSchema.parse({ accountId: w.rdn, assetClass: "ID_STOCK", symbol: "bbca", name: "Bank Central Asia", ...raw }));
const add = (w: World, id: string, raw: Record<string, unknown>) => addInvestmentTransaction(w.userId, id, investmentTxSchema.parse(raw));
const edit = (w: World, id: string, txId: string, raw: Record<string, unknown>) =>
  updateInvestmentTransaction(w.userId, id, txId, investmentTxSchema.parse(raw));
const price = (w: World, id: string, date: string, p: string) => upsertAssetPrice(w.userId, id, priceSchema.parse({ date, price: p }));
const pos = async (w: World, asOf?: string) => (await listPortfolio(w.userId, asOf ? { asOf: d(asOf) } : {})).positions;

// --- SQL mentah ke ledger ---------------------------------------------------
/** Σ amount entry ledger (belum dihapus) yang tertaut ke transaksi investasi aset itu. */
async function ledgerOfAsset(userId: string, investmentId: string): Promise<{ net: string; entries: number; types: string[] }> {
  const rows = await db.$queryRaw<{ net: string; entries: bigint; types: string[] }[]>`
    SELECT COALESCE(SUM(e.amount), 0)::text AS net,
           COUNT(e.id) AS entries,
           COALESCE(ARRAY_AGG(DISTINCT t.type::text), ARRAY[]::text[]) AS types
      FROM investment_transactions it
      JOIN transactions t ON t.id = it.transaction_id AND t.deleted_at IS NULL
      JOIN transaction_entries e ON e.transaction_id = t.id
     WHERE it.investment_id = ${investmentId}::uuid AND it.user_id = ${userId}::uuid`;
  return { net: Number(rows[0]!.net).toFixed(4), entries: Number(rows[0]!.entries), types: rows[0]!.types };
}
/** Saldo akun murni dari SQL: Σ semua entry akun (termasuk saldo awal) pada transaksi yang belum dihapus. */
async function ledgerBalance(userId: string, accountId: string): Promise<string> {
  const rows = await db.$queryRaw<{ s: string }[]>`
    SELECT COALESCE(SUM(e.amount), 0)::text AS s
      FROM transaction_entries e JOIN transactions t ON t.id = e.transaction_id AND t.deleted_at IS NULL
     WHERE e.user_id = ${userId}::uuid AND e.account_id = ${accountId}::uuid`;
  return Number(rows[0]!.s).toFixed(4);
}
async function snapshot(w: World, investmentId: string) {
  const inv = await db.investmentTransaction.findMany({ where: { investmentId }, orderBy: { id: "asc" } });
  const txs = await db.transaction.findMany({ where: { userId: w.userId }, include: { entries: { orderBy: { id: "asc" } } }, orderBy: { id: "asc" } });
  return {
    inv: JSON.stringify(inv),
    txs: JSON.stringify(txs),
    balance: await balance(w.userId, w.rdn),
    sql: await ledgerBalance(w.userId, w.rdn),
  };
}

// ---------------------------------------------------------------------------
// Skenario BBCA (1 lot = 100 lembar). Perhitungan manual:
//  B1 05-Jan beli 200 @9.000: gross 1.800.000, fee 0,15% = 2.700 -> kas -1.802.700; qty 200, cost 1.802.700
//  B2 12-Jan beli 300 @9.500: gross 2.850.000, fee 4.275 -> kas -2.854.275; qty 500, cost 4.656.975 (avg 9.313,95)
//  S1 20-Jan jual 100 @10.000: gross 1.000.000, fee 1.500, pajak 1.000 -> kas +997.500
//       costOut = 4.656.975 x 100/500 = 931.395; realized 66.105; qty 400, cost 3.725.580
//  DV 01-Feb dividen kotor 200.000 pajak 20.000 -> net 180.000
//  SP 10-Feb split 1:2 -> qty 800, cost tetap 3.725.580 (avg 4.656,975)
//  S2 20-Feb jual 300 @5.200: gross 1.560.000, fee 2.340, pajak 1.560 -> kas +1.556.100
//       costOut = 3.725.580 x 300/800 = 1.397.092,5; realized 159.007,5; qty 500, cost 2.328.487,5
//  Σ realized 225.112,5; dividen 180.000; invested 4.656.975
//  Harga manual 01-Mar 5.500 -> MV 2.750.000; unrealized 421.512,5
//  total return = 225.112,5 + 421.512,5 + 180.000 = 826.625; ROI = 826.625 / 4.656.975 = 0,177503
//  Saldo RDN = 100.000.000 - 4.656.975 + 997.500 + 180.000 + 1.556.100 = 98.076.625
// ---------------------------------------------------------------------------
async function bbca(label: string) {
  const w = await world(label);
  const a = await newAsset(w);
  const ids: Record<string, string> = {};
  const rec = async (key: string, raw: Record<string, unknown>) => {
    const r = await add(w, a.id, raw);
    ids[key] = r.transactions.find((t) => t.date === raw.date && t.type === raw.type)!.id;
    return r;
  };
  await rec("b1", { type: "BUY", date: "2026-01-05", quantity: "200", price: "9000", fee: "2700" });
  await rec("b2", { type: "BUY", date: "2026-01-12", quantity: "300", price: "9500", fee: "4275" });
  await rec("s1", { type: "SELL", date: "2026-01-20", quantity: "100", price: "10000", fee: "1500", tax: "1000" });
  await rec("dv", { type: "DIVIDEND", date: "2026-02-01", grossAmount: "200000", tax: "20000" });
  await rec("sp", { type: "SPLIT", date: "2026-02-10", ratio: "2" });
  await rec("s2", { type: "SELL", date: "2026-02-20", quantity: "300", price: "5200", fee: "2340", tax: "1560" });
  return { w, a, ids };
}

describe("skenario BBCA: beli bertahap, jual sebagian, dividen, split, jual lagi", () => {
  it("qty, cost, avg, realized, dividen, ROI, saldo RDN, dan nilai pasar cocok dengan hitungan manual dan ledger SQL", async () => {
    const { w, a } = await bbca("e2e-bbca");
    await price(w, a.id, "2026-01-31", "9800"); // sebelum split
    await price(w, a.id, "2026-03-01", "5500"); // sesudah split

    const detail = await getInvestment(w.userId, a.id, { asOf: d("2026-03-15") });
    expect(detail).toMatchObject({
      quantity: q(500),
      cost: m(2_328_487.5),
      avgCost: "4656.97500000",
      invested: m(4_656_975),
      realized: m(225_112.5),
      dividends: m(180_000),
      price: "5500.00000000",
      priceSource: "PRICE",
      marketValue: m(2_750_000),
      unrealized: m(421_512.5),
      totalReturn: m(826_625),
      roi: "0.177503",
    });

    // riwayat per transaksi (terbaru dulu): SELL2, SPLIT, DIVIDEND, SELL1, BUY2, BUY1
    const byDate = Object.fromEntries(detail.transactions.map((t) => [t.date, t]));
    expect(byDate["2026-01-05"]).toMatchObject({ cashAmount: m(-1_802_700), quantityAfter: q(200), avgCostAfter: "9013.50000000" });
    expect(byDate["2026-01-12"]).toMatchObject({ cashAmount: m(-2_854_275), quantityAfter: q(500), avgCostAfter: "9313.95000000" });
    expect(byDate["2026-01-20"]).toMatchObject({ cashAmount: m(997_500), realized: m(66_105), quantityAfter: q(400), avgCostAfter: "9313.95000000" });
    expect(byDate["2026-02-01"]).toMatchObject({ cashAmount: m(180_000) });
    expect(byDate["2026-02-10"]).toMatchObject({ quantityAfter: q(800), avgCostAfter: "4656.97500000" });
    expect(byDate["2026-02-20"]).toMatchObject({ cashAmount: m(1_556_100), realized: m(159_007.5), quantityAfter: q(500) });

    // ledger mentah: 5 entry (BUY, BUY, SELL, DIVIDEND, SELL), tanpa entry untuk split
    const led = await ledgerOfAsset(w.userId, a.id);
    expect(led.entries).toBe(5);
    expect(led.types.sort()).toEqual(["INCOME", "INVESTMENT"]);
    expect(led.net).toBe(m(-4_656_975 + 997_500 + 180_000 + 1_556_100)); // -1.923.375
    expect(await ledgerBalance(w.userId, w.rdn)).toBe(m(98_076_625));
    expect(await balance(w.userId, w.rdn)).toBe(m(98_076_625));
    // tak ada transaksi ledger untuk SPLIT
    expect(await db.investmentTransaction.count({ where: { investmentId: a.id, transactionId: null } })).toBe(1);

    // time travel: 15 Feb (sesudah split, sebelum S2). harga manual 31 Jan 9.800 disesuaikan split -> 4.900
    const mid = (await pos(w, "2026-02-15"))[0]!;
    expect(mid).toMatchObject({
      quantity: q(800),
      cost: m(3_725_580),
      realized: m(66_105),
      dividends: m(180_000),
      price: "4900.00000000",
      priceDate: "2026-01-31",
      marketValue: m(3_920_000),
      unrealized: m(194_420),
    });
    // 25 Jan (sebelum dividen & split): 400 lembar, harga 9.800 belum ada (31 Jan) -> harga transaksi SELL1 10.000
    expect((await pos(w, "2026-01-25"))[0]).toMatchObject({ quantity: q(400), cost: m(3_725_580), priceSource: "TRADE", price: "10000.00000000", marketValue: m(4_000_000) });

    // dashboard: nilai portofolio dan kekayaan memakai angka yang sama
    const dash = await getDashboard(w.userId, dashboardQuery.parse({ period: "custom", from: "2026-02-01", to: "2026-03-31" }));
    expect(dash.wealth.portfolioValue).toBe(m(2_750_000));
    expect(dash.wealth.netWorth).toBe(m(5_000_000 + 98_076_625 + 2_750_000));
    expect(dash.wealth.investmentValue).toBe(m(98_076_625 + 2_750_000));
    expect(dash.flow.income).toBe(m(180_000)); // dividen bersih; trade bukan pemasukan
    expect(dash.flow.expense).toBe(m(0));
  });

  it("koreksi (a): kurangi qty BUY pertama sehingga SELL sesudahnya masih valid -> angka dihitung ulang", async () => {
    const { w, a, ids } = await bbca("e2e-corr-a");
    // B1 menjadi 150 @9.000: gross 1.350.000, fee 2.025 -> 1.352.025. Total qty 450, cost 1.352.025 + 2.854.275 = 4.206.300
    const r = await edit(w, a.id, ids.b1!, { type: "BUY", date: "2026-01-05", quantity: "150", price: "9000", fee: "2025" });
    // S1: costOut = 4.206.300 x 100/450 = 934.733,3333...; realized = 997.500 - 934.733,333 = 62.766,6667; cost 3.271.566,6667 qty 350
    // SP x2 -> 700; S2 300/700: costOut = 4.206.300/3 = 1.402.100 persis; realized 1.556.100 - 1.402.100 = 154.000
    // cost akhir = 4.206.300 - 934.733,333.. - 1.402.100 = 1.869.466,6667; qty 400; Σ realized = 216.766,6667
    expect(r).toMatchObject({
      quantity: q(400),
      cost: m(1_869_466.6667),
      invested: m(4_206_300),
      realized: m(216_766.6667),
      dividends: m(180_000),
    });
    const by = Object.fromEntries(r.transactions.map((t) => [t.date, t]));
    expect(by["2026-01-20"]).toMatchObject({ realized: m(62_766.6667), quantityAfter: q(350) });
    expect(by["2026-02-20"]).toMatchObject({ realized: m(154_000), quantityAfter: q(400) });

    // ledger: entry BUY1 ditulis ulang -1.352.025; saldo = 100.000.000 - 4.206.300 + 997.500 + 180.000 + 1.556.100
    const led = await ledgerOfAsset(w.userId, a.id);
    expect(led.entries).toBe(5);
    expect(led.net).toBe(m(-4_206_300 + 997_500 + 180_000 + 1_556_100));
    expect(await ledgerBalance(w.userId, w.rdn)).toBe(m(98_527_300));
    expect(await balance(w.userId, w.rdn)).toBe(m(98_527_300));
    // tidak ada ledger "yatim" yang masih hidup: tepat 5 transaksi tertaut + 2 saldo awal
    expect(await db.transaction.count({ where: { userId: w.userId, deletedAt: null } })).toBe(5 + 2);
  });

  it("koreksi (b): hapus BUY kedua membuat S2 melebihi kepemilikan -> 422 lewat API dan tidak ada perubahan apa pun", async () => {
    const { w, a, ids } = await bbca("e2e-corr-b");
    const before = await snapshot(w, a.id);
    const viewBefore = JSON.stringify(await getInvestment(w.userId, a.id));

    // tanpa B2: B1 200 -> S1 100 (sisa 100) -> split x2 = 200 -> S2 minta 300 (>200)
    const err = await catchError(() => deleteInvestmentTransaction(w.userId, a.id, ids.b2!));
    expect(err).toMatchObject({
      code: "VALIDATION_ERROR",
      details: { transactionId: ids.s2, date: "2026-02-20", held: q(200), requested: q(300) },
    });
    expect(await snapshot(w, a.id)).toEqual(before);
    expect(JSON.stringify(await getInvestment(w.userId, a.id))).toBe(viewBefore);
  });

  it("koreksi (b'): penghapusan yang sama lewat route DELETE mengembalikan 422 dan data utuh", async () => {
    const A: TestAccount = await createAccount("e2e-api-del");
    accounts.push(A.userId);
    const rdn = (await mkAccount(A.userId, "RDN", { type: "INVESTMENT", opening: "50000000", openingDate: "2020-01-01" })).id;
    const w: World = { userId: A.userId, rdn, bank: rdn };
    const a = await newAsset(w);
    const b = (await add(w, a.id, { type: "BUY", date: "2026-01-01", quantity: "100", price: "1000" })).transactions[0]!.id;
    await add(w, a.id, { type: "SELL", date: "2026-01-02", quantity: "100", price: "1100" });
    const before = await snapshot(w, a.id);
    const res = await call(txIdRoute.DELETE, `/api/v1/investments/${a.id}/transactions/${b}`, { method: "DELETE", cookie: A.cookie, id: a.id, params: { txId: b } });
    expect(res.status).toBe(422);
    expect(res.error.details).toMatchObject({ date: "2026-01-02", held: q(0), requested: q(100) });
    expect(await snapshot(w, a.id)).toEqual(before);
  });

  it("koreksi (c): memindahkan tanggal SELL ke sebelum BUY pertama -> 422; ke antara BUY1 dan BUY2 -> angka dihitung ulang", async () => {
    const { w, a, ids } = await bbca("e2e-corr-c");
    const before = await snapshot(w, a.id);
    const sell1 = { type: "SELL", quantity: "100", price: "10000", fee: "1500", tax: "1000" };

    const bad = await catchError(() => edit(w, a.id, ids.s1!, { ...sell1, date: "2026-01-04" }));
    expect(bad).toMatchObject({ code: "VALIDATION_ERROR", details: { transactionId: ids.s1, date: "2026-01-04", held: q(0), requested: q(100) } });
    // tepat di hari BUY1 (createdAt SELL lebih awal dari? tidak: SELL yang diedit mempertahankan createdAt aslinya yang lebih baru dari B1)
    expect(await snapshot(w, a.id)).toEqual(before);

    // 08-Jan: sesudah B1 (qty 200, cost 1.802.700; avg 9.013,5), sebelum B2.
    // costOut = 901.350; realized = 997.500 - 901.350 = 96.150; sisa 100 cost 901.350
    // B2: qty 400, cost 3.755.625. SP x2: 800. S2 300/800: costOut = 1.408.359,375; realized 147.740,625
    // Σ realized = 243.890,625 -> 243.890,6250 (4 desimal persis); cost akhir 2.347.265,625; qty 500
    const r = await edit(w, a.id, ids.s1!, { ...sell1, date: "2026-01-08" });
    expect(r).toMatchObject({ quantity: q(500), cost: m(2_347_265.625), realized: m(243_890.625), invested: m(4_656_975) });
    const by = Object.fromEntries(r.transactions.map((t) => [t.type + t.date, t]));
    expect(by["SELL2026-01-08"]).toMatchObject({ realized: m(96_150), quantityAfter: q(100) });
    expect(by["SELL2026-02-20"]).toMatchObject({ realized: m(147_740.625) });
    // arus kas sama persis -> saldo RDN tidak berubah, tetapi transaksi ledger SELL1 bertanggal baru
    expect(await ledgerBalance(w.userId, w.rdn)).toBe(m(98_076_625));
    const sellLedger = await db.$queryRaw<{ d: string }[]>`
      SELECT t.transaction_date::text AS d FROM investment_transactions it JOIN transactions t ON t.id = it.transaction_id
       WHERE it.id = ${ids.s1}::uuid`;
    expect(sellLedger[0]!.d).toBe("2026-01-08");
    // saldo RDN pada 10-Jan (antara SELL dan BUY2): 100.000.000 - 1.802.700 + 997.500
    expect(await balance(w.userId, w.rdn, "2026-01-10")).toBe(m(100_000_000 - 1_802_700 + 997_500));
  });

  it("koreksi (d): ubah rasio split -> angka benar; rasio yang membuat S2 berlebih -> 422 tanpa perubahan", async () => {
    const { w, a, ids } = await bbca("e2e-corr-d");
    const sp = (ratio: string) => ({ type: "SPLIT", date: "2026-02-10", ratio });

    // rasio 3: qty 400 x 3 = 1.200, cost 3.725.580. S2 300/1200: costOut = 931.395; realized 624.705
    // qty akhir 900, cost 2.794.185; Σ realized = 66.105 + 624.705 = 690.810
    const r3 = await edit(w, a.id, ids.sp!, sp("3"));
    expect(r3).toMatchObject({ quantity: q(900), cost: m(2_794_185), realized: m(690_810) });
    expect(await ledgerBalance(w.userId, w.rdn)).toBe(m(98_076_625)); // split tanpa arus kas

    // reverse split 1:2 (0,5): 400 x 0,5 = 200 < 300 -> ditolak
    const before = await snapshot(w, a.id);
    const err = await catchError(() => edit(w, a.id, ids.sp!, sp("0.5")));
    expect(err).toMatchObject({ code: "VALIDATION_ERROR", details: { transactionId: ids.s2, date: "2026-02-20", held: q(200), requested: q(300) } });
    expect(await snapshot(w, a.id)).toEqual(before);

    // reverse split 1:2 yang masih cukup (S2 dikurangi tak perlu): rasio 0,8 -> 320 >= 300
    // costOut = 3.725.580 x 300/320 = 3.492.731,25; realized = 1.556.100 - 3.492.731,25 = -1.936.631,25
    const r08 = await edit(w, a.id, ids.sp!, sp("0.8"));
    expect(r08).toMatchObject({ quantity: q(20), cost: m(232_848.75), realized: m(66_105 - 1_936_631.25) });
  });
});

// ---------------------------------------------------------------------------
describe("urutan dalam hari yang sama", () => {
  it("SPLIT diproses lebih dulu dari BUY di hari yang sama, apa pun urutan pencatatannya", async () => {
    // Dua dunia: SPLIT dicatat sesudah BUY, dan SPLIT dicatat sebelum BUY. Hasil harus sama:
    // 100 @100 (01-Jan) -> hari 10-Jan: split x2 DULU (200) lalu BUY 50 @60: qty 250, cost 10.000 + 3.000 = 13.000
    for (const splitFirst of [false, true]) {
      const w = await world(`e2e-sameday-${splitFirst}`);
      const a = await newAsset(w);
      await add(w, a.id, { type: "BUY", date: "2026-01-01", quantity: "100", price: "100" });
      const buy = { type: "BUY", date: "2026-01-10", quantity: "50", price: "60" };
      const split = { type: "SPLIT", date: "2026-01-10", ratio: "2" };
      const r = splitFirst
        ? (await add(w, a.id, split), await add(w, a.id, buy))
        : (await add(w, a.id, buy), await add(w, a.id, split));
      expect(r).toMatchObject({ quantity: q(250), cost: m(13_000), invested: m(13_000) });
      const buyRow = r.transactions.find((t) => t.type === "BUY" && t.date === "2026-01-10")!;
      expect(buyRow.quantityAfter).toBe(q(250));
      expect(buyRow.avgCostAfter).toBe("52.00000000");
      const splitRow = r.transactions.find((t) => t.type === "SPLIT")!;
      expect(splitRow.quantityAfter).toBe(q(200)); // split mendahului BUY
      expect(await ledgerBalance(w.userId, w.rdn)).toBe(m(100_000_000 - 10_000 - 3_000));
    }
  });

  it("dua transaksi sehari: urutan createdAt menentukan; mengubah BUY tidak menggeser urutannya terhadap SELL", async () => {
    const w = await world("e2e-createdat");
    const a = await newAsset(w);
    await add(w, a.id, { type: "BUY", date: "2026-01-01", quantity: "20", price: "100" });
    const sellId = (await add(w, a.id, { type: "SELL", date: "2026-01-05", quantity: "15", price: "120" })).transactions[0]!.id;
    const buyId = (await add(w, a.id, { type: "BUY", date: "2026-01-05", quantity: "5", price: "110" })).transactions[0]!.id;
    // paksa createdAt deterministik (tanpa bergantung pada resolusi milidetik): SELL lebih dulu daripada BUY
    await db.investmentTransaction.update({ where: { id: sellId }, data: { createdAt: new Date("2026-01-05T08:00:00Z") } });
    await db.investmentTransaction.update({ where: { id: buyId }, data: { createdAt: new Date("2026-01-05T09:00:00Z") } });
    const stamp = async (id: string) => (await db.investmentTransaction.findUniqueOrThrow({ where: { id } })).createdAt.toISOString();

    // SELL mendahului BUY hari itu: menjual 22 butuh 22 > 20 yang dimiliki -> 422 walau total hari itu cukup
    expect(await catchError(() => edit(w, a.id, sellId, { type: "SELL", date: "2026-01-05", quantity: "22", price: "120" }))).toMatchObject({
      code: "VALIDATION_ERROR",
      details: { date: "2026-01-05", held: q(20), requested: q(22) },
    });
    // mengubah BUY (dibuat belakangan) tidak boleh memindahkannya ke depan SELL; createdAt dipertahankan
    const buyStamp = await stamp(buyId);
    const r = await edit(w, a.id, buyId, { type: "BUY", date: "2026-01-05", quantity: "6", price: "111" });
    expect(await stamp(buyId)).toBe(buyStamp);
    const rows = r.transactions.filter((t) => t.date === "2026-01-05");
    // daftar terbaru dulu: BUY (belakangan) lalu SELL; urutan replay SELL -> BUY: qty sesudah SELL 5, sesudah BUY 11
    expect(rows.map((t) => [t.type, t.quantityAfter])).toEqual([["BUY", q(11)], ["SELL", q(5)]]);
    // mengubah SELL (dibuat lebih awal) juga mempertahankan urutan
    const sellStamp = await stamp(sellId);
    await edit(w, a.id, sellId, { type: "SELL", date: "2026-01-05", quantity: "16", price: "120" });
    expect(await stamp(sellId)).toBe(sellStamp);
    // cost: 20 @100 = 2.000; jual 16: costOut 1.600, realized 16 x 120 - 1.600 = 320; sisa 4 cost 400; + BUY 6 @111 = 666 -> qty 10 cost 1.066
    expect(await getInvestment(w.userId, a.id)).toMatchObject({ quantity: q(10), cost: m(1_066), realized: m(320) });
  });
});

// ---------------------------------------------------------------------------
describe("reksa dana unit pecahan dan kripto", () => {
  it("reksa dana 123,4567891234 unit: jual sebagian lalu habis -> realized persis, cost 0, realized = Σ arus kas ledger", async () => {
    const w = await world("e2e-reksa");
    const a = await newAsset(w, { assetClass: "MUTUAL_FUND", symbol: null, name: "Reksa Dana Pasar Uang" });
    expect(a.unit).toBe("UNIT");
    // beli 123,4567891234 x 1.234,5678 = 152.415,7765 (dibulatkan 4 desimal dari 152.415,77652...)
    await add(w, a.id, { type: "BUY", date: "2026-01-05", quantity: "123.4567891234", price: "1234.5678" });
    // jual 23,4567891234 @1.300,1234: hasil 30.496,7204; costOut = 152.415,7765 x 23,4567891234/123,4567891234 = 28.958,9965 (tepat 28.958,99652...)
    //   realized1 = 1.537,7239; cost sisa = 123.456,78 (tepat)
    const afterPartial = await add(w, a.id, { type: "SELL", date: "2026-01-10", quantity: "23.4567891234", price: "1300.1234" });
    expect(afterPartial).toMatchObject({ quantity: q(100), cost: m(123_456.78), realized: m(1_537.7239) });
    expect(afterPartial.transactions[0]).toMatchObject({ cashAmount: m(30_496.7204), realized: m(1_537.7239) });
    expect(afterPartial.avgCost).toBe("1234.56779965"); // cost sebenarnya 123.456,779965 (di atas dibulatkan 4 desimal)
    // jual habis 100 unit @1.400,5 = 140.050; costOut = seluruh sisa 123.456,78; realized2 = 16.593,22
    const sold = await add(w, a.id, { type: "SELL", date: "2026-01-20", quantity: "100", price: "1400.5" });
    expect(sold).toMatchObject({ quantity: q(0), cost: m(0), avgCost: null, realized: m(18_130.9439), archivable: true });
    expect(sold.transactions[0]).toMatchObject({ realized: m(16_593.22), avgCostAfter: null });
    // Σ realized = 30.496,7204 + 140.050 - 152.415,7765 = 18.130,9439 persis
    const led = await ledgerOfAsset(w.userId, a.id);
    expect(led.net).toBe(m(18_130.9439)); // cost 0 sesudah habis -> total kas bersih ledger = laba terealisasi
    expect(await ledgerBalance(w.userId, w.rdn)).toBe(m(100_000_000 + 18_130.9439));
    // membeli lagi setelah habis: cost mulai dari nol
    const again = await add(w, a.id, { type: "BUY", date: "2026-02-01", quantity: "10", price: "1500" });
    expect(again).toMatchObject({ quantity: q(10), cost: m(15_000), avgCost: "1500.00000000", realized: m(18_130.9439) });
  });

  it("kripto: qty sangat kecil x harga sangat besar, jual sebagian, nilai pasar dari harga manual", async () => {
    const w = await world("e2e-crypto");
    const a = await newAsset(w, { assetClass: "CRYPTO", symbol: "btc", name: "Bitcoin" });
    // 0,0000000123 x 1.234.567.890,12345678 = 15,18518... -> 15,1852
    const b = await add(w, a.id, { type: "BUY", date: "2026-01-05", quantity: "0.0000000123", price: "1234567890.12345678" });
    expect(b).toMatchObject({ quantity: "0.0000000123", cost: m(15.1852) });
    expect(b.transactions[0]).toMatchObject({ grossAmount: m(15.1852), price: "1234567890.12345678", cashAmount: m(-15.1852) });
    // jual 0,000000006 @2.000.000.000,5 = 12,0000003 -> 12,0000; costOut = 15,1852 x 6/12,3 = 7,40741...; realized 4,5926
    const s = await add(w, a.id, { type: "SELL", date: "2026-01-06", quantity: "0.000000006", price: "2000000000.5" });
    expect(s).toMatchObject({ quantity: "0.0000000063", cost: m(7.7778), realized: m(4.5926) });
    // harga manual 3.000.000.000: nilai pasar = 0,0000000063 x 3e9 = 18,9
    await price(w, a.id, "2026-01-10", "3000000000");
    const p = (await pos(w, "2026-01-11"))[0]!;
    expect(p).toMatchObject({ marketValue: m(18.9), unrealized: m(11.1222), price: "3000000000.00000000" });
    expect((await ledgerOfAsset(w.userId, a.id)).net).toBe(m(-15.1852 + 12));
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000 - 15.1852 + 12));
  });
});

// ---------------------------------------------------------------------------
describe("aset USD dengan kurs per user", () => {
  it("dashboard tiap user memakai kursnya sendiri; mengubah kurs A tidak memengaruhi B; user tanpa kurs -> missingRates", async () => {
    const setup = async (label: string) => {
      const userId = await makeUser(label);
      users.push(userId);
      // saldo awal 10.000 USD; beli 10 @200 fee 5 -> kas -2.005 = 7.995 USD; harga manual 220 -> nilai pasar 2.200 USD
      const rdn = (await mkAccount(userId, "RDN USD", { type: "INVESTMENT", currency: "USD", opening: "10000", openingDate: "2020-01-01" })).id;
      const w: World = { userId, rdn, bank: rdn };
      const a = await newAsset(w, { assetClass: "US_STOCK", symbol: "aapl", name: "Apple" });
      await add(w, a.id, { type: "BUY", date: "2026-01-05", quantity: "10", price: "200", fee: "5" });
      await price(w, a.id, "2026-02-01", "220");
      return w;
    };
    const A = await setup("e2e-usd-a");
    const B = await setup("e2e-usd-b");
    const C = await setup("e2e-usd-c");
    await upsertFxRate(A.userId, upsertFxRateSchema.parse({ currency: "USD", date: "2026-01-01", rate: "16000.5" }));
    await upsertFxRate(B.userId, upsertFxRateSchema.parse({ currency: "USD", date: "2026-01-01", rate: "15000" }));
    const query = dashboardQuery.parse({ period: "custom", from: "2026-02-01", to: "2026-02-28" });

    const dashA = await getDashboard(A.userId, query);
    const dashB = await getDashboard(B.userId, query);
    // A: 2.200 x 16.000,5 = 35.201.100; total aset (7.995 + 2.200) x 16.000,5 = 10.195 x 16.000,5 = 163.125.097,5
    expect(dashA.wealth.portfolioValue).toBe(m(35_201_100));
    expect(dashA.wealth.totalAssets).toBe(m(163_125_097.5));
    // B: 2.200 x 15.000 = 33.000.000; total aset 10.195 x 15.000 = 152.925.000
    expect(dashB.wealth.portfolioValue).toBe(m(33_000_000));
    expect(dashB.wealth.totalAssets).toBe(m(152_925_000));
    expect(dashA.missingRates).toEqual([]);

    // portofolio per user juga terisolasi, dan metrik aset tetap dalam USD
    const posA = (await pos(A, "2026-02-15"))[0]!;
    expect(posA).toMatchObject({ currency: "USD", cost: m(2_005), marketValue: m(2_200), unrealized: m(195), fxRate: "16000.5000000000", marketValueBase: m(35_201_100) });
    expect((await pos(B, "2026-02-15"))[0]).toMatchObject({ fxRate: "15000.0000000000", marketValueBase: m(33_000_000) });

    // user C tanpa kurs: USD masuk missingRates, nilai portofolio tidak ikut dihitung
    const dashC = await getDashboard(C.userId, query);
    expect(dashC.missingRates).toContain("USD");
    expect(dashC.wealth.portfolioValue).toBe(m(0));

    // A mengubah kurs (tanggal baru): B dan C tidak berubah
    await upsertFxRate(A.userId, upsertFxRateSchema.parse({ currency: "USD", date: "2026-01-15", rate: "17000" }));
    expect((await getDashboard(A.userId, query)).wealth.portfolioValue).toBe(m(2_200 * 17_000)); // kurs terbaru <= asOf
    expect((await getDashboard(B.userId, query)).wealth.portfolioValue).toBe(m(33_000_000));
    expect((await getDashboard(C.userId, query)).missingRates).toContain("USD");
    // kurs di DB tersimpan per user
    expect(await db.fxRate.count({ where: { userId: { in: [A.userId, B.userId, C.userId] } } })).toBe(3);
  });
});
