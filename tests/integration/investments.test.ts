import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fxIdRoute from "@/app/api/v1/fx-rates/[id]/route";
import * as fxRoute from "@/app/api/v1/fx-rates/route";
import * as archiveRoute from "@/app/api/v1/investments/[id]/archive/route";
import * as priceIdRoute from "@/app/api/v1/investments/[id]/prices/[priceId]/route";
import * as pricesRoute from "@/app/api/v1/investments/[id]/prices/route";
import * as invIdRoute from "@/app/api/v1/investments/[id]/route";
import * as txIdRoute from "@/app/api/v1/investments/[id]/transactions/[txId]/route";
import * as txRoute from "@/app/api/v1/investments/[id]/transactions/route";
import * as invRoute from "@/app/api/v1/investments/route";
import { toDbDate } from "@/lib/dates";
import { upsertFxRateSchema } from "@/server/modules/fx/fx.schema";
import { deleteFxRate, listFxRates, upsertFxRate } from "@/server/modules/fx/fx.service";
import {
  createInvestmentSchema,
  investmentTxSchema,
  priceSchema,
  updateInvestmentSchema,
} from "@/server/modules/investments/investments.schema";
import {
  addInvestmentTransaction,
  createInvestment,
  deleteAssetPrice,
  deleteInvestment,
  deleteInvestmentTransaction,
  getInvestment,
  getPortfolioValues,
  listPortfolio,
  setInvestmentArchived,
  updateInvestment,
  updateInvestmentTransaction,
  upsertAssetPrice,
} from "@/server/modules/investments/investments.service";
import { createTransactionSchema } from "@/server/modules/transactions/transactions.schema";
import { deleteTransaction, restoreTransaction, updateTransaction } from "@/server/modules/transactions/transactions.service";
import { createAccount, createToken, deleteAccount, type TestAccount } from "../support/auth-helpers";
import { catchError } from "../support/factories";
import { balance, call, catId, d, db, liveTxCount, makeUser, mkAccount, removeUsers, sysCatId } from "../support/finance";

const users: string[] = [];
const accountsToDelete: string[] = [];

afterAll(async () => {
  await removeUsers(users);
  for (const id of accountsToDelete) await deleteAccount(id);
  await db.$disconnect();
});

const m = (n: number) => n.toFixed(4);
const q = (n: number | string) => Number(n).toFixed(10);

async function world(label = "inv") {
  const userId = await makeUser(label);
  users.push(userId);
  const rdn = (await mkAccount(userId, "RDN BCA Sekuritas", { type: "INVESTMENT", opening: "100000000", openingDate: "2020-01-01" })).id;
  const bank = (await mkAccount(userId, "BCA", { opening: "5000000", openingDate: "2020-01-01" })).id;
  return { userId, rdn, bank };
}
type World = Awaited<ReturnType<typeof world>>;

const newAsset = (w: World, raw: Record<string, unknown> = {}) =>
  createInvestment(
    w.userId,
    createInvestmentSchema.parse({ accountId: w.rdn, assetClass: "ID_STOCK", symbol: "bbca", name: "Bank Central Asia", ...raw }),
  );
const add = (w: World, id: string, raw: Record<string, unknown>) => addInvestmentTransaction(w.userId, id, investmentTxSchema.parse(raw));
const edit = (w: World, id: string, txId: string, raw: Record<string, unknown>) =>
  updateInvestmentTransaction(w.userId, id, txId, investmentTxSchema.parse(raw));
const buy = (date: string, quantity: string, price: string, extra: Record<string, unknown> = {}) => ({
  type: "BUY",
  date,
  quantity,
  price,
  ...extra,
});
const sell = (date: string, quantity: string, price: string, extra: Record<string, unknown> = {}) => ({
  type: "SELL",
  date,
  quantity,
  price,
  ...extra,
});

const rowOf = (txId: string) =>
  db.investmentTransaction.findUniqueOrThrow({
    where: { id: txId },
    include: { transaction: { include: { entries: true } } },
  });

// ---------------------------------------------------------------------------
describe("ledger: saldo RDN dan transaksi tertaut", () => {
  it("BUY, SELL, dan dividen menggerakkan saldo RDN dengan tipe ledger yang benar", async () => {
    const w = await world();
    const a = await newAsset(w);
    expect(a.unit).toBe("SHARE");
    expect(a.symbol).toBe("BBCA");
    expect(a.currency).toBe("IDR");

    const afterBuy = await add(w, a.id, buy("2026-01-05", "200", "9000", { fee: "1000" }));
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000 - 1_801_000));
    const buyTx = afterBuy.transactions[0]!;
    expect(buyTx).toMatchObject({ type: "BUY", cashAmount: m(-1_801_000), withCashFlow: true, grossAmount: m(1_800_000), quantityAfter: q(200) });
    const buyRow = await rowOf(buyTx.id);
    expect(buyRow.transaction).toMatchObject({ type: "INVESTMENT", idempotencyKey: `invest:${buyTx.id}`, deletedAt: null });
    expect(buyRow.transaction!.entries).toHaveLength(1);
    expect(buyRow.transaction!.entries[0]).toMatchObject({ accountId: w.rdn, categoryId: null });
    expect(buyRow.transaction!.entries[0]!.amount.toFixed(4)).toBe(m(-1_801_000));

    const afterSell = await add(w, a.id, sell("2026-01-10", "100", "10000", { fee: "500", tax: "1000" }));
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000 - 1_801_000 + 998_500));
    expect(afterSell.transactions[0]).toMatchObject({ type: "SELL", cashAmount: m(998_500), realized: m(98_000), quantityAfter: q(100), avgCostAfter: "9005.00000000" });
    expect(afterSell).toMatchObject({ quantity: q(100), cost: m(900_500), realized: m(98_000), invested: m(1_801_000) });

    const afterDiv = await add(w, a.id, { type: "DIVIDEND", date: "2026-02-01", grossAmount: "50000", tax: "5000" });
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000 - 1_801_000 + 998_500 + 45_000));
    const divRow = await rowOf(afterDiv.transactions[0]!.id);
    expect(divRow.transaction).toMatchObject({ type: "INCOME" });
    expect(divRow.transaction!.entries[0]).toMatchObject({ categoryId: await sysCatId(w.userId, "DIVIDEND") });
    expect(divRow.transaction!.entries[0]!.amount.toFixed(4)).toBe(m(45_000));
    expect(afterDiv.dividends).toBe(m(45_000));
    expect(afterDiv.transactions.map((t) => t.type)).toEqual(["DIVIDEND", "SELL", "BUY"]);
  });

  it("BUY tanpa arus kas dan BUY bernilai 0 tidak membuat ledger; SPLIT juga tidak", async () => {
    const w = await world();
    const a = await newAsset(w);
    const before = await liveTxCount(w.userId);
    const r = await add(w, a.id, buy("2026-01-05", "100", "9000", { withCashFlow: false }));
    expect(r.transactions[0]).toMatchObject({ withCashFlow: false, cashAmount: null, transactionId: null });
    await add(w, a.id, buy("2026-01-06", "10", "0")); // hadiah/bonus: total kas 0
    await add(w, a.id, { type: "SPLIT", date: "2026-01-07", ratio: "2" });
    expect(await liveTxCount(w.userId)).toBe(before);
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000));
    const detail = await getInvestment(w.userId, a.id);
    expect(detail.quantity).toBe(q(220));
    expect(detail.transactions[0]).toMatchObject({ type: "SPLIT", splitRatio: "2.00000000", transactionId: null, cashAmount: null });
  });

  it("edit: nominal dan tanggal ditulis ulang, saldo mengikuti, balance_checks sesudah tanggal lama/baru menjadi STALE", async () => {
    const w = await world();
    const a = await newAsset(w);
    const r = await add(w, a.id, buy("2026-02-01", "100", "1000"));
    const txId = r.transactions[0]!.id;
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000 - 100_000));
    const mkCheck = (date: string) =>
      db.balanceCheck.create({
        data: { userId: w.userId, accountId: w.rdn, checkedDate: toDbDate(d(date)), actualBalance: "0", computedBalance: "0", difference: "0", status: "MATCHED" },
      });
    const early = await mkCheck("2026-01-15");
    const late = await mkCheck("2026-03-01");

    const edited = await edit(w, a.id, txId, buy("2026-02-10", "100", "1100"));
    expect(edited.transactions[0]).toMatchObject({ date: "2026-02-10", price: "1100.00000000", cashAmount: m(-110_000) });
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000 - 110_000));
    const row = await rowOf(txId);
    expect(row.transaction!.transactionDate.toISOString().slice(0, 10)).toBe("2026-02-10");
    expect(row.transaction!.entries[0]!.amount.toFixed(4)).toBe(m(-110_000));
    expect((await db.balanceCheck.findUniqueOrThrow({ where: { id: late.id } })).status).toBe("STALE");
    expect((await db.balanceCheck.findUniqueOrThrow({ where: { id: early.id } })).status).toBe("MATCHED");

    // tanggal dimajukan ke sebelum cek awal: cek awal ikut STALE
    await edit(w, a.id, txId, buy("2026-01-01", "100", "1100"));
    expect((await db.balanceCheck.findUniqueOrThrow({ where: { id: early.id } })).status).toBe("STALE");
  });

  it("mengubah BUY dari dengan arus kas ke tanpa arus kas dan sebaliknya", async () => {
    const w = await world();
    const a = await newAsset(w);
    const txId = (await add(w, a.id, buy("2026-02-01", "100", "1000"))).transactions[0]!.id;
    const ledger1 = (await rowOf(txId)).transactionId!;

    const off = await edit(w, a.id, txId, buy("2026-02-01", "100", "1000", { withCashFlow: false }));
    expect(off.transactions[0]).toMatchObject({ withCashFlow: false, cashAmount: null });
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000));
    expect((await rowOf(txId)).transactionId).toBeNull();
    expect((await db.transaction.findUniqueOrThrow({ where: { id: ledger1 } })).deletedAt).not.toBeNull();

    const on = await edit(w, a.id, txId, buy("2026-02-01", "100", "1000", { withCashFlow: true }));
    expect(on.transactions[0]).toMatchObject({ withCashFlow: true, cashAmount: m(-100_000) });
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000 - 100_000));
    const ledger2 = await db.transaction.findUniqueOrThrow({ where: { id: (await rowOf(txId)).transactionId! } });
    expect(ledger2.id).not.toBe(ledger1);
    expect(ledger2.idempotencyKey!.startsWith(`invest:${txId}`)).toBe(true);
    expect(ledger2.idempotencyKey).not.toBe(`invest:${txId}`);

    // hapus: ledger ikut terhapus, baris investasi hilang
    await deleteInvestmentTransaction(w.userId, a.id, txId);
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000));
    expect(await db.investmentTransaction.count({ where: { investmentId: a.id } })).toBe(0);
  });

  it("hapus SELL: saldo kembali dan ledger di-soft-delete; hapus dividen: pemasukan hilang", async () => {
    const w = await world();
    const a = await newAsset(w);
    await add(w, a.id, buy("2026-01-05", "100", "1000"));
    const s = (await add(w, a.id, sell("2026-01-06", "50", "1200"))).transactions[0]!.id;
    const dv = (await add(w, a.id, { type: "DIVIDEND", date: "2026-01-07", grossAmount: "1000" })).transactions[0]!.id;
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000 - 100_000 + 60_000 + 1_000));
    const sellLedger = (await rowOf(s)).transactionId!;
    const divLedger = (await rowOf(dv)).transactionId!;

    const afterDelSell = await deleteInvestmentTransaction(w.userId, a.id, s);
    expect(afterDelSell.quantity).toBe(q(100));
    expect(afterDelSell.realized).toBe(m(0));
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000 - 100_000 + 1_000));
    expect((await db.transaction.findUniqueOrThrow({ where: { id: sellLedger } })).deletedAt).not.toBeNull();

    await deleteInvestmentTransaction(w.userId, a.id, dv);
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000 - 100_000));
    expect((await db.transaction.findUniqueOrThrow({ where: { id: divLedger } })).deletedAt).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe("koreksi riwayat yang membuat penjualan melebihi kepemilikan ditolak dan di-rollback", () => {
  it("hapus/kurangi BUY lama, majukan SELL, tambah SELL berlebih", async () => {
    const w = await world();
    const a = await newAsset(w);
    const b = (await add(w, a.id, buy("2026-01-01", "10", "100"))).transactions[0]!.id;
    const s = (await add(w, a.id, sell("2026-01-10", "10", "120"))).transactions[0]!.id;
    const balanceBefore = await balance(w.userId, w.rdn);
    const liveBefore = await liveTxCount(w.userId);

    const delBuy = await catchError(() => deleteInvestmentTransaction(w.userId, a.id, b));
    expect(delBuy).toMatchObject({
      code: "VALIDATION_ERROR",
      details: { transactionId: s, date: "2026-01-10", held: q(0), requested: q(10) },
    });
    expect((delBuy as Error).message).toContain("10 Jan 2026");

    expect(await catchError(() => edit(w, a.id, b, buy("2026-01-01", "5", "100")))).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await catchError(() => edit(w, a.id, s, sell("2025-12-31", "10", "120")))).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await catchError(() => add(w, a.id, sell("2026-01-20", "1", "120")))).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await catchError(() => add(w, a.id, sell("2026-01-05", "11", "120")))).toMatchObject({ code: "VALIDATION_ERROR" });

    // semuanya utuh
    expect(await balance(w.userId, w.rdn)).toBe(balanceBefore);
    expect(await liveTxCount(w.userId)).toBe(liveBefore);
    const detail = await getInvestment(w.userId, a.id);
    expect(detail.transactions.map((t) => t.type)).toEqual(["SELL", "BUY"]);
    expect(detail.transactions[1]).toMatchObject({ quantity: q(10), date: "2026-01-01" });
    expect((await db.transaction.findUniqueOrThrow({ where: { id: (await rowOf(b)).transactionId! } })).deletedAt).toBeNull();
  });

  it("mengubah atau menghapus SPLIT yang menopang penjualan ditolak", async () => {
    const w = await world();
    const a = await newAsset(w);
    await add(w, a.id, buy("2026-01-01", "10", "100"));
    const sp = (await add(w, a.id, { type: "SPLIT", date: "2026-01-05", ratio: "5" })).transactions[0]!.id;
    await add(w, a.id, sell("2026-01-06", "40", "30"));
    expect(await catchError(() => edit(w, a.id, sp, { type: "SPLIT", date: "2026-01-05", ratio: "2" }))).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await catchError(() => deleteInvestmentTransaction(w.userId, a.id, sp))).toMatchObject({ code: "VALIDATION_ERROR" });
    expect((await rowOf(sp)).splitRatio!.toFixed(8)).toBe("5.00000000");
    // rasio yang lebih besar boleh
    expect((await edit(w, a.id, sp, { type: "SPLIT", date: "2026-01-05", ratio: "10" })).quantity).toBe(q(60));
  });
});

// ---------------------------------------------------------------------------
describe("transaksi invest: tidak dikelola modul transaksi umum", () => {
  it("edit/hapus/pulihkan ditolak (409); setelah dihapus modul investasi tidak bisa dipulihkan", async () => {
    const w = await world();
    const a = await newAsset(w);
    const b = (await add(w, a.id, buy("2026-01-01", "10", "100"))).transactions[0]!;
    const dv = (await add(w, a.id, { type: "DIVIDEND", date: "2026-01-02", grossAmount: "500" })).transactions[0]!;
    const food = await catId(w.userId, "Hiburan");
    const input = createTransactionSchema.parse({ type: "EXPENSE", accountId: w.rdn, categoryId: food, amount: "1000", date: "2026-01-03" });

    for (const t of [b, dv]) {
      expect(await catchError(() => updateTransaction(w.userId, t.transactionId!, input))).toMatchObject({ code: "CONFLICT" });
      expect(await catchError(() => deleteTransaction(w.userId, t.transactionId!))).toMatchObject({ code: "CONFLICT" });
    }
    const balanceNow = await balance(w.userId, w.rdn);

    await deleteInvestmentTransaction(w.userId, a.id, dv.id);
    await deleteInvestmentTransaction(w.userId, a.id, b.id);
    for (const t of [b, dv]) {
      expect(await catchError(() => restoreTransaction(w.userId, t.transactionId!))).toMatchObject({ code: "CONFLICT" });
      expect((await db.transaction.findUniqueOrThrow({ where: { id: t.transactionId! } })).deletedAt).not.toBeNull();
    }
    expect(balanceNow).not.toBe(await balance(w.userId, w.rdn));
    expect(await balance(w.userId, w.rdn)).toBe(m(100_000_000));
  });
});

// ---------------------------------------------------------------------------
describe("validasi aset dan transaksi", () => {
  it("akun harus INVESTMENT, aktif, milik sendiri", async () => {
    const w = await world();
    const other = await world("inv-other");
    expect(await catchError(() => newAsset(w, { accountId: w.bank }))).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await catchError(() => newAsset(w, { accountId: other.rdn }))).toMatchObject({ code: "NOT_FOUND" });
    const archived = (await mkAccount(w.userId, "RDN lama", { type: "INVESTMENT" })).id;
    await db.account.update({ where: { id: archived }, data: { archivedAt: new Date() } });
    expect(await catchError(() => newAsset(w, { accountId: archived }))).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("mata uang aset mengikuti akun; simbol ganda 409; kelas berbeda boleh; satuan bawaan per kelas", async () => {
    const w = await world();
    const usd = (await mkAccount(w.userId, "RDN USD", { type: "INVESTMENT", currency: "USD" })).id;
    expect((await newAsset(w, { accountId: usd, assetClass: "US_STOCK", symbol: "aapl", name: "Apple" })).currency).toBe("USD");
    await newAsset(w);
    expect(await catchError(() => newAsset(w))).toMatchObject({ code: "CONFLICT" });
    expect((await newAsset(w, { assetClass: "ETF" })).unit).toBe("SHARE");
    expect((await newAsset(w, { assetClass: "MUTUAL_FUND", symbol: null, name: "Reksa dana A" })).unit).toBe("UNIT");
    expect((await newAsset(w, { assetClass: "GOLD", symbol: null, name: "Emas Antam" })).unit).toBe("GRAM");
    expect((await newAsset(w, { assetClass: "CRYPTO", symbol: "btc", name: "Bitcoin" })).unit).toBe("COIN");
    expect((await newAsset(w, { assetClass: "SUKUK", symbol: null, name: "SBSN" })).unit).toBe("NOMINAL");
  });

  it("nominal tidak masuk akal ditolak: proceeds negatif, dividen bersih ≤ 0, melebihi NUMERIC(20,4)", async () => {
    const w = await world();
    const a = await newAsset(w);
    await add(w, a.id, buy("2026-01-01", "10", "100"));
    expect(await catchError(() => add(w, a.id, sell("2026-01-02", "1", "100", { fee: "200" })))).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await catchError(() => add(w, a.id, { type: "DIVIDEND", date: "2026-01-02", grossAmount: "100", tax: "100" }))).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(
      await catchError(() => add(w, a.id, buy("2026-01-02", "99999999999999999", "99999999"))),
    ).toMatchObject({ code: "VALIDATION_ERROR" });
    const buyId = (await getInvestment(w.userId, a.id)).transactions[0]!.id;
    expect(await catchError(() => edit(w, a.id, buyId, { type: "SPLIT", date: "2026-01-01", ratio: "2" }))).toMatchObject({
      code: "VALIDATION_ERROR",
    });
    expect((await getInvestment(w.userId, a.id)).transactions).toHaveLength(1);
  });

  it("ubah aset: akun & satuan terkunci setelah ada transaksi; nama/simbol/catatan boleh", async () => {
    const w = await world();
    const a = await newAsset(w);
    const patch = (raw: Record<string, unknown>) => updateInvestment(w.userId, a.id, updateInvestmentSchema.parse(raw));
    const other = (await mkAccount(w.userId, "RDN 2", { type: "INVESTMENT" })).id;
    expect((await patch({ accountId: other })).accountId).toBe(other); // belum ada transaksi
    expect((await patch({ unit: "UNIT" })).unit).toBe("UNIT");
    await patch({ accountId: w.rdn, unit: "SHARE" });
    await add(w, a.id, buy("2026-01-01", "10", "100"));
    expect(await catchError(() => patch({ accountId: other }))).toMatchObject({ code: "CONFLICT" });
    expect(await catchError(() => patch({ unit: "GRAM" }))).toMatchObject({ code: "CONFLICT" });
    const renamed = await patch({ name: "BCA", symbol: "bbca2", notes: "catatan" });
    expect(renamed).toMatchObject({ name: "BCA", symbol: "BBCA2", notes: "catatan" });
    expect(await catchError(() => patch({ accountId: w.bank }))).toMatchObject({ code: "CONFLICT" });
  });

  it("tipe transaksi tidak bisa diubah saat edit; akun diarsipkan menolak transaksi baru", async () => {
    const w = await world();
    const a = await newAsset(w);
    const b = (await add(w, a.id, buy("2026-01-01", "10", "100"))).transactions[0]!.id;
    expect(await catchError(() => edit(w, a.id, b, sell("2026-01-01", "10", "100")))).toMatchObject({ code: "VALIDATION_ERROR" });
    await db.account.update({ where: { id: w.rdn }, data: { archivedAt: new Date() } });
    expect(await catchError(() => add(w, a.id, buy("2026-01-02", "1", "100")))).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await catchError(() => edit(w, a.id, b, buy("2026-01-01", "11", "100")))).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("arsip hanya bila kuantitas 0; aset arsip menolak transaksi; hapus aset hanya tanpa transaksi", async () => {
    const w = await world();
    const a = await newAsset(w);
    const b = (await add(w, a.id, buy("2026-01-01", "10", "100"))).transactions[0]!.id;
    expect((await getInvestment(w.userId, a.id)).archivable).toBe(false);
    expect(await catchError(() => setInvestmentArchived(w.userId, a.id, true))).toMatchObject({ code: "CONFLICT" });
    expect(await catchError(() => deleteInvestment(w.userId, a.id))).toMatchObject({ code: "CONFLICT" });

    await add(w, a.id, sell("2026-01-02", "10", "110"));
    expect((await getInvestment(w.userId, a.id)).archivable).toBe(true);
    const archived = await setInvestmentArchived(w.userId, a.id, true);
    expect(archived.archived).toBe(true);
    expect(await catchError(() => add(w, a.id, buy("2026-01-03", "1", "100")))).toMatchObject({ code: "CONFLICT" });
    const hidden = await listPortfolio(w.userId);
    expect(hidden.positions).toHaveLength(0);
    // Baris arsip disembunyikan, tetapi untung terealisasi tetap ikut total.
    expect(hidden.totals.realized).toBe(m(100));
    const withArchived = await listPortfolio(w.userId, { includeArchived: true });
    expect(withArchived.positions).toHaveLength(1);
    expect(withArchived.totals.realized).toBe(m(100));
    expect(await catchError(() => setInvestmentArchived(w.userId, a.id, true))).toMatchObject({ code: "CONFLICT" });
    expect((await setInvestmentArchived(w.userId, a.id, false)).archived).toBe(false);
    expect(await catchError(() => setInvestmentArchived(w.userId, a.id, false))).toMatchObject({ code: "CONFLICT" });
    void b;

    const empty = await newAsset(w, { symbol: "tlkm", name: "Telkom" });
    expect(empty.deletable).toBe(true);
    await upsertAssetPrice(w.userId, empty.id, priceSchema.parse({ date: "2026-01-01", price: "3000" }));
    await deleteInvestment(w.userId, empty.id);
    expect(await db.investment.count({ where: { id: empty.id } })).toBe(0);
    expect(await db.assetPrice.count({ where: { investmentId: empty.id } })).toBe(0);
  });
});

// ---------------------------------------------------------------------------
describe("harga, portofolio, dan kurs per user", () => {
  it("nilai pasar memakai harga manual, fallback ke harga transaksi, dan disesuaikan split", async () => {
    const w = await world();
    const a = await newAsset(w);
    await add(w, a.id, buy("2026-01-05", "200", "9000"));
    const priced = await upsertAssetPrice(w.userId, a.id, priceSchema.parse({ date: "2026-01-31", price: "9500" }));
    expect(priced.prices).toEqual([expect.objectContaining({ date: "2026-01-31", price: "9500.00000000" })]);

    const at = async (asOf: string) => (await listPortfolio(w.userId, { asOf: d(asOf) })).positions[0]!;
    expect(await at("2026-01-04")).toMatchObject({ quantity: q(0), marketValue: m(0), price: null });
    expect(await at("2026-01-10")).toMatchObject({ priceSource: "TRADE", price: "9000.00000000", priceDate: "2026-01-05", marketValue: m(1_800_000) });
    const p = await at("2026-02-15");
    expect(p).toMatchObject({
      priceSource: "PRICE",
      priceDate: "2026-01-31",
      marketValue: m(1_900_000),
      cost: m(1_800_000),
      unrealized: m(100_000),
      unrealizedPct: "0.055556",
      totalReturn: m(100_000),
      roi: "0.055556",
      fxRate: "1.0000000000",
      marketValueBase: m(1_900_000),
    });
    const port = await listPortfolio(w.userId, { asOf: d("2026-02-15") });
    expect(port.totals).toMatchObject({ marketValue: m(1_900_000), cost: m(1_800_000), unrealized: m(100_000), roi: "0.055556" });
    expect(port.allocation).toEqual([{ assetClass: "ID_STOCK", value: m(1_900_000), share: "1.000000" }]);

    // split 1:5 setelah harga dicatat → harga disesuaikan, nilai pasar tetap
    await add(w, a.id, { type: "SPLIT", date: "2026-02-10", ratio: "5" });
    expect(await at("2026-02-15")).toMatchObject({ quantity: q(1000), price: "1900.00000000", marketValue: m(1_900_000), avgCost: "1800.00000000" });
    expect(await at("2026-02-09")).toMatchObject({ quantity: q(200), price: "9500.00000000" });

    // harga dihapus → fallback ke transaksi
    const detail = await deleteAssetPrice(w.userId, a.id, priced.prices[0]!.id);
    expect(detail.prices).toHaveLength(0);
    expect(await at("2026-02-15")).toMatchObject({ priceSource: "TRADE", price: "1800.00000000" });

    // upsert menimpa pada tanggal yang sama
    await upsertAssetPrice(w.userId, a.id, priceSchema.parse({ date: "2026-03-01", price: "2000" }));
    const again = await upsertAssetPrice(w.userId, a.id, priceSchema.parse({ date: "2026-03-01", price: "2100" }));
    expect(again.prices).toHaveLength(1);
    expect(again.prices[0]!.price).toBe("2100.00000000");
  });

  it("aset USD: tanpa kurs masuk missingRates dan tidak ikut total; kurs per user terisolasi", async () => {
    const A = await world("inv-fx-a");
    const B = await world("inv-fx-b");
    const setup = async (w: World) => {
      const usdAcc = (await mkAccount(w.userId, "RDN USD", { type: "INVESTMENT", currency: "USD", opening: "10000", openingDate: "2020-01-01" })).id;
      const idr = await newAsset(w);
      await add(w, idr.id, buy("2026-01-05", "100", "1000"));
      const usd = await newAsset(w, { accountId: usdAcc, assetClass: "US_STOCK", symbol: "aapl", name: "Apple" });
      await add(w, usd.id, buy("2026-01-05", "10", "200"));
      return usd.id;
    };
    const usdA = await setup(A);
    await setup(B);
    const asOf = d("2026-02-01");

    const noRate = await listPortfolio(A.userId, { asOf });
    expect(noRate.missingRates).toEqual(["USD"]);
    expect(noRate.totals.marketValue).toBe(m(100_000));
    expect(noRate.positions.find((x) => x.id === usdA)).toMatchObject({ fxRate: null, marketValueBase: null, marketValue: m(2000) });

    const rate = await upsertFxRate(A.userId, upsertFxRateSchema.parse({ currency: "usd", date: "2026-01-01", rate: "16000.5" }));
    expect(rate).toMatchObject({ currency: "USD", quoteCurrency: "IDR", date: "2026-01-01", rate: "16000.5000000000" });
    const withRate = await listPortfolio(A.userId, { asOf });
    expect(withRate.missingRates).toEqual([]);
    expect(withRate.baseCurrency).toBe("IDR");
    expect(withRate.positions.find((x) => x.id === usdA)).toMatchObject({ fxRate: "16000.5000000000", marketValueBase: m(32_001_000) });
    expect(withRate.totals.marketValue).toBe(m(32_101_000));
    expect(withRate.allocation.map((x) => x.assetClass)).toEqual(["US_STOCK", "ID_STOCK"]);

    // user B tidak terpengaruh kurs A
    const forB = await listPortfolio(B.userId, { asOf });
    expect(forB.missingRates).toEqual(["USD"]);
    expect(await listFxRates(B.userId)).toEqual([]);
    expect(await listFxRates(A.userId)).toHaveLength(1);

    // upsert tanggal sama menimpa; hapus kurs user lain 404; mata uang dasar ditolak
    const updated = await upsertFxRate(A.userId, upsertFxRateSchema.parse({ currency: "USD", date: "2026-01-01", rate: "16100" }));
    expect(updated.id).toBe(rate.id);
    expect(await listFxRates(A.userId)).toHaveLength(1);
    expect(await catchError(() => deleteFxRate(B.userId, rate.id))).toMatchObject({ code: "NOT_FOUND" });
    expect(await catchError(() => upsertFxRate(A.userId, upsertFxRateSchema.parse({ currency: "idr", date: "2026-01-01", rate: "1" })))).toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await deleteFxRate(A.userId, rate.id);
    expect((await listPortfolio(A.userId, { asOf })).missingRates).toEqual(["USD"]);
  });

  it("harga 0 adalah harga sah; ROI null bila tidak ada modal", async () => {
    const w = await world();
    const a = await newAsset(w);
    await add(w, a.id, buy("2026-01-05", "1", "0", { withCashFlow: true }));
    const p = (await listPortfolio(w.userId, { asOf: d("2026-01-06") })).positions[0]!;
    expect(p).toMatchObject({ price: "0.00000000", marketValue: m(0), roi: null });
    expect((await listPortfolio(w.userId)).unpricedIds).toEqual([]);
  });

  it("getPortfolioValues: per tanggal dan kelas, split, serta akun di luar kekayaan dikecualikan", async () => {
    const w = await world();
    const a = await newAsset(w);
    await add(w, a.id, buy("2026-01-05", "200", "9000"));
    await add(w, a.id, { type: "SPLIT", date: "2026-02-10", ratio: "5" });
    const crypto = await newAsset(w, { assetClass: "CRYPTO", symbol: "btc", name: "Bitcoin" });
    await add(w, crypto.id, buy("2026-01-06", "0.00012345", "1000000000"));
    const dates = [d("2026-01-04"), d("2026-01-05"), d("2026-01-06"), d("2026-02-10"), d("2026-02-11")];

    const { values, missing } = await getPortfolioValues(w.userId, dates);
    expect(missing).toEqual([]);
    expect(values.get(dates[0]!)!.total.toString()).toBe("0");
    expect(values.get(dates[1]!)!.total.toString()).toBe("1800000");
    expect(values.get(dates[2]!)!.total.toString()).toBe("1923450"); // + 0.00012345 × 1e9
    expect(values.get(dates[2]!)!.byClass.get("CRYPTO")!.toString()).toBe("123450");
    // harga transaksi 9000 sebelum split → /5 setelah split; qty ×5: nilai sama
    expect(values.get(dates[4]!)!.byClass.get("ID_STOCK")!.toString()).toBe("1800000");

    await db.account.update({ where: { id: w.rdn }, data: { includeInNetWorth: false } });
    const excluded = await getPortfolioValues(w.userId, dates);
    expect(excluded.values.get(dates[4]!)!.total.toString()).toBe("0");
    // akun diarsipkan tetap dihitung
    await db.account.update({ where: { id: w.rdn }, data: { includeInNetWorth: true, archivedAt: new Date() } });
    expect((await getPortfolioValues(w.userId, dates)).values.get(dates[1]!)!.total.toString()).toBe("1800000");
  });

  it("crypto pecahan kecil: kuantitas 10 desimal tersimpan persis", async () => {
    const w = await world();
    const a = await newAsset(w, { assetClass: "CRYPTO", symbol: "btc", name: "Bitcoin" });
    const r = await add(w, a.id, buy("2026-01-05", "0.0000000001", "1000000"));
    expect(r.quantity).toBe("0.0000000001");
    // 1e-10 × 1.000.000 = 0,0001 (batas skala uang 4 desimal)
    expect(r.transactions[0]!.grossAmount).toBe("0.0001");
    expect(r.cost).toBe("0.0001");
  });
});

// ---------------------------------------------------------------------------
describe("API investasi dan kurs", () => {
  let A: TestAccount;
  let B: TestAccount;
  let rdnA: string;
  let readToken = "";
  beforeAll(async () => {
    A = await createAccount("inv-api-a");
    B = await createAccount("inv-api-b");
    accountsToDelete.push(A.userId, B.userId);
    rdnA = (await mkAccount(A.userId, "RDN", { type: "INVESTMENT", opening: "10000000", openingDate: "2020-01-01" })).id;
    readToken = (await createToken(A.cookie, { scopes: ["investments:read"] })).token;
    expect(readToken).not.toBe("");
  });

  const post = (body: unknown, actor: { cookie?: string; bearer?: string } = { cookie: A.cookie }) =>
    call(invRoute.POST, "/api/v1/investments", { method: "POST", body, ...actor });

  it("alur lengkap lewat sesi: aset, transaksi, harga, arsip, hapus", async () => {
    const created = await post({ accountId: rdnA, assetClass: "ID_STOCK", symbol: "goto", name: "GoTo" });
    expect(created.status).toBe(201);
    const id = created.data.id as string;
    expect(created.data).toMatchObject({ symbol: "GOTO", unit: "SHARE", currency: "IDR", quantity: q(0), transactions: [], prices: [] });

    const buyRes = await call(txRoute.POST, `/api/v1/investments/${id}/transactions`, {
      method: "POST",
      cookie: A.cookie,
      id,
      body: { type: "BUY", date: "2026-01-05", quantity: "1000", price: "100.5", fee: "100" },
    });
    expect(buyRes.status).toBe(201);
    expect(buyRes.data).toMatchObject({ quantity: q(1000), cost: m(100_600) });
    const txId = buyRes.data.transactions[0].id as string;
    expect(await balance(A.userId, rdnA)).toBe(m(10_000_000 - 100_600));

    const patched = await call(txIdRoute.PATCH, `/api/v1/investments/${id}/transactions/${txId}`, {
      method: "PATCH",
      cookie: A.cookie,
      id,
      params: { txId },
      body: { type: "BUY", date: "2026-01-05", quantity: "1000", price: "101", fee: "0" },
    });
    expect(patched.status).toBe(200);
    expect(patched.data.cost).toBe(m(101_000));

    const priced = await call(pricesRoute.PUT, `/api/v1/investments/${id}/prices`, { method: "PUT", cookie: A.cookie, id, body: { date: "2026-01-31", price: "110" } });
    expect(priced.status).toBe(200);
    const priceId = priced.data.prices[0].id as string;

    const detail = await call(invIdRoute.GET, `/api/v1/investments/${id}?asOf=2026-02-01`, { cookie: A.cookie, id });
    expect(detail.status).toBe(200);
    expect(detail.data).toMatchObject({ marketValue: m(110_000), unrealized: m(9_000) });

    const list = await call(invRoute.GET, "/api/v1/investments?asOf=2026-02-01", { cookie: A.cookie });
    expect(list.status).toBe(200);
    expect(list.data).toMatchObject({ asOf: "2026-02-01", baseCurrency: "IDR" });
    expect(list.data.positions.map((x: { id: string }) => x.id)).toContain(id);
    expect((await call(invRoute.GET, "/api/v1/investments?asOf=bukan-tanggal", { cookie: A.cookie })).status).toBe(422);

    expect((await call(archiveRoute.POST, `/api/v1/investments/${id}/archive`, { method: "POST", cookie: A.cookie, id })).status).toBe(409);
    expect((await call(invIdRoute.DELETE, `/api/v1/investments/${id}`, { method: "DELETE", cookie: A.cookie, id })).status).toBe(409);

    const sold = await call(txRoute.POST, `/api/v1/investments/${id}/transactions`, {
      method: "POST",
      cookie: A.cookie,
      id,
      body: { type: "SELL", date: "2026-02-01", quantity: "1000", price: "120" },
    });
    expect(sold.status).toBe(201);
    const archived = await call(archiveRoute.POST, `/api/v1/investments/${id}/archive`, { method: "POST", cookie: A.cookie, id });
    expect(archived.status).toBe(200);
    expect(archived.data.archived).toBe(true);
    expect((await call(archiveRoute.DELETE, `/api/v1/investments/${id}/archive`, { method: "DELETE", cookie: A.cookie, id })).data.archived).toBe(false);

    const tooMuch = await call(txIdRoute.DELETE, `/api/v1/investments/${id}/transactions/${txId}`, { method: "DELETE", cookie: A.cookie, id, params: { txId } });
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.error.details).toMatchObject({ date: "2026-02-01" });

    const delPrice = await call(priceIdRoute.DELETE, `/api/v1/investments/${id}/prices/${priceId}`, { method: "DELETE", cookie: A.cookie, id, params: { priceId } });
    expect(delPrice.status).toBe(200);
    expect(delPrice.data.prices).toEqual([]);

    const patchAsset = await call(invIdRoute.PATCH, `/api/v1/investments/${id}`, { method: "PATCH", cookie: A.cookie, id, body: { name: "GoTo Gojek Tokopedia" } });
    expect(patchAsset.data.name).toBe("GoTo Gojek Tokopedia");
    const empty = await post({ accountId: rdnA, assetClass: "CRYPTO", symbol: "eth", name: "Ether" });
    const del = await call(invIdRoute.DELETE, `/api/v1/investments/${empty.data.id}`, { method: "DELETE", cookie: A.cookie, id: empty.data.id });
    expect(del.status).toBe(204);
  });

  it("validasi body: kuantitas/harga/rasio, jenis yang ditunda, UUID salah", async () => {
    const id = (await post({ accountId: rdnA, assetClass: "ETF", symbol: "xyz", name: "ETF XYZ" })).data.id as string;
    const send = (body: unknown) =>
      call(txRoute.POST, `/api/v1/investments/${id}/transactions`, { method: "POST", cookie: A.cookie, id, body });
    const ok = { type: "BUY", date: "2026-01-05", quantity: "1", price: "1" };
    expect((await send(ok)).status).toBe(201);
    expect((await send({ ...ok, quantity: 1 })).status).toBe(422); // number
    expect((await send({ ...ok, quantity: "0" })).status).toBe(422);
    expect((await send({ ...ok, quantity: "1.12345678901" })).status).toBe(422); // 11 desimal
    expect((await send({ ...ok, quantity: "1".repeat(19) })).status).toBe(422); // 19 digit
    expect((await send({ ...ok, quantity: "1".repeat(18) + ".1234567890" })).status).not.toBe(201); // 18.10 lolos skema; ditolak nominal
    expect((await send({ ...ok, price: "-1" })).status).toBe(422);
    expect((await send({ ...ok, price: "1.123456789" })).status).toBe(422); // 9 desimal
    expect((await send({ type: "SPLIT", date: "2026-01-05", ratio: "0" })).status).toBe(422);
    expect((await send({ type: "SPLIT", date: "2026-01-05", ratio: "1".repeat(11) })).status).toBe(422);
    expect((await send({ type: "INTEREST", date: "2026-01-05", grossAmount: "100" })).status).toBe(422);
    expect((await send({ type: "FEE", date: "2026-01-05", fee: "100" })).status).toBe(422);
    expect((await call(invIdRoute.GET, "/api/v1/investments/bukan-uuid", { cookie: A.cookie, id: "bukan-uuid" })).status).toBe(404);
    expect((await post({ accountId: rdnA, assetClass: "BITCOIN", name: "X" })).status).toBe(422);
    expect((await call(fxRoute.PUT, "/api/v1/fx-rates", { method: "PUT", cookie: A.cookie, body: { currency: "USD", date: "2026-01-01", rate: "0" } })).status).toBe(422);
    expect((await call(fxRoute.PUT, "/api/v1/fx-rates", { method: "PUT", cookie: A.cookie, body: { currency: "USD", date: "2026-01-01", rate: "1.12345678901" } })).status).toBe(422);
  });

  it("kurs: upsert, daftar, hapus, dan mata uang dasar ditolak", async () => {
    const put = await call(fxRoute.PUT, "/api/v1/fx-rates", { method: "PUT", cookie: A.cookie, body: { currency: "SGD", date: "2026-01-01", rate: "12000" } });
    expect(put.status).toBe(200);
    expect(put.data).toMatchObject({ currency: "SGD", quoteCurrency: "IDR", rate: "12000.0000000000" });
    const list = await call(fxRoute.GET, "/api/v1/fx-rates", { cookie: A.cookie });
    expect(list.data.items.map((r: { currency: string }) => r.currency)).toContain("SGD");
    const own = await call(fxRoute.PUT, "/api/v1/fx-rates", { method: "PUT", cookie: A.cookie, body: { currency: "IDR", date: "2026-01-01", rate: "1" } });
    expect(own.status).toBe(422);
    const id = put.data.id as string;
    expect((await call(fxIdRoute.DELETE, `/api/v1/fx-rates/${id}`, { method: "DELETE", cookie: B.cookie, id })).status).toBe(404);
    expect((await call(fxRoute.GET, "/api/v1/fx-rates", { cookie: B.cookie })).data.items).toEqual([]);
    expect((await call(fxIdRoute.DELETE, `/api/v1/fx-rates/${id}`, { method: "DELETE", cookie: A.cookie, id })).status).toBe(204);
  });

  it("user B mendapat 404 untuk aset, transaksi, harga, arsip milik A", async () => {
    const created = await post({ accountId: rdnA, assetClass: "ID_STOCK", symbol: "asii", name: "Astra" });
    const id = created.data.id as string;
    const withTx = await call(txRoute.POST, `/api/v1/investments/${id}/transactions`, {
      method: "POST",
      cookie: A.cookie,
      id,
      body: { type: "BUY", date: "2026-01-05", quantity: "100", price: "100" },
    });
    const txId = withTx.data.transactions[0].id as string;
    const priceId = (await call(pricesRoute.PUT, `/api/v1/investments/${id}/prices`, { method: "PUT", cookie: A.cookie, id, body: { date: "2026-01-06", price: "101" } })).data.prices[0].id as string;
    const asB = { cookie: B.cookie, id };

    expect((await call(invIdRoute.GET, `/api/v1/investments/${id}`, asB)).status).toBe(404);
    expect((await call(invIdRoute.PATCH, `/api/v1/investments/${id}`, { ...asB, method: "PATCH", body: { name: "x" } })).status).toBe(404);
    expect((await call(invIdRoute.DELETE, `/api/v1/investments/${id}`, { ...asB, method: "DELETE" })).status).toBe(404);
    expect((await call(archiveRoute.POST, `/api/v1/investments/${id}/archive`, { ...asB, method: "POST" })).status).toBe(404);
    expect(
      (await call(txRoute.POST, `/api/v1/investments/${id}/transactions`, { ...asB, method: "POST", body: { type: "BUY", date: "2026-01-05", quantity: "1", price: "1" } })).status,
    ).toBe(404);
    expect(
      (await call(txIdRoute.PATCH, `/api/v1/investments/${id}/transactions/${txId}`, { ...asB, params: { txId }, method: "PATCH", body: { type: "BUY", date: "2026-01-05", quantity: "1", price: "1" } })).status,
    ).toBe(404);
    expect((await call(txIdRoute.DELETE, `/api/v1/investments/${id}/transactions/${txId}`, { ...asB, params: { txId }, method: "DELETE" })).status).toBe(404);
    expect((await call(pricesRoute.PUT, `/api/v1/investments/${id}/prices`, { ...asB, method: "PUT", body: { date: "2026-01-06", price: "1" } })).status).toBe(404);
    expect((await call(priceIdRoute.DELETE, `/api/v1/investments/${id}/prices/${priceId}`, { ...asB, params: { priceId }, method: "DELETE" })).status).toBe(404);
    // B tidak bisa membuat aset di akun milik A
    const intoA = await post({ accountId: rdnA, assetClass: "ETF", name: "x" }, { cookie: B.cookie });
    expect(intoA.status).toBe(404);
    const listB = await call(invRoute.GET, "/api/v1/investments", { cookie: B.cookie });
    expect(listB.data.positions).toEqual([]);
    // data A utuh
    expect((await call(invIdRoute.GET, `/api/v1/investments/${id}`, { cookie: A.cookie, id })).data).toMatchObject({ quantity: q(100) });
  });

  it("scope: token investments:read hanya GET; tanpa scope 403; mutasi dengan token 401; tanpa auth 401", async () => {
    const created = await post({ accountId: rdnA, assetClass: "ID_STOCK", symbol: "tlkm", name: "Telkom" });
    const id = created.data.id as string;
    expect((await call(invRoute.GET, "/api/v1/investments", { bearer: readToken })).status).toBe(200);
    expect((await call(invIdRoute.GET, `/api/v1/investments/${id}`, { bearer: readToken, id })).status).toBe(200);
    expect((await call(fxRoute.GET, "/api/v1/fx-rates", { bearer: readToken })).status).toBe(200);

    expect((await post({ accountId: rdnA, assetClass: "ID_STOCK", name: "x" }, { bearer: readToken })).status).toBe(401);
    expect((await call(invIdRoute.PATCH, `/api/v1/investments/${id}`, { method: "PATCH", bearer: readToken, id, body: { name: "x" } })).status).toBe(401);
    expect((await call(invIdRoute.DELETE, `/api/v1/investments/${id}`, { method: "DELETE", bearer: readToken, id })).status).toBe(401);
    expect(
      (await call(txRoute.POST, `/api/v1/investments/${id}/transactions`, { method: "POST", bearer: readToken, id, body: { type: "BUY", date: "2026-01-05", quantity: "1", price: "1" } })).status,
    ).toBe(401);
    expect((await call(pricesRoute.PUT, `/api/v1/investments/${id}/prices`, { method: "PUT", bearer: readToken, id, body: { date: "2026-01-06", price: "1" } })).status).toBe(401);
    expect((await call(fxRoute.PUT, "/api/v1/fx-rates", { method: "PUT", bearer: readToken, body: { currency: "USD", date: "2026-01-01", rate: "1" } })).status).toBe(401);

    const noScope = (await createToken(A.cookie, { scopes: ["planning:read"] })).token;
    expect((await call(invRoute.GET, "/api/v1/investments", { bearer: noScope })).status).toBe(403);
    expect((await call(invIdRoute.GET, `/api/v1/investments/${id}`, { bearer: noScope, id })).status).toBe(403);
    expect((await call(fxRoute.GET, "/api/v1/fx-rates", { bearer: noScope })).status).toBe(403);
    expect((await call(invRoute.GET, "/api/v1/investments")).status).toBe(401);
    // token user A tidak membaca data user B
    const tokenB = (await createToken(B.cookie, { scopes: ["investments:read"] })).token;
    expect((await call(invIdRoute.GET, `/api/v1/investments/${id}`, { bearer: tokenB, id })).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
describe("hapus user dengan data investasi dan kurs", () => {
  it("cascade berhasil (aset, transaksi, ledger, harga, kurs)", async () => {
    const userId = await makeUser("inv-del");
    users.push(userId);
    const rdn = (await mkAccount(userId, "RDN", { type: "INVESTMENT", opening: "1000000", openingDate: "2020-01-01" })).id;
    const a = await createInvestment(userId, createInvestmentSchema.parse({ accountId: rdn, assetClass: "ID_STOCK", symbol: "bbca", name: "BCA" }));
    const w = { userId, rdn, bank: rdn } as World;
    await add(w, a.id, buy("2026-01-05", "100", "100"));
    await add(w, a.id, sell("2026-01-06", "50", "110"));
    await add(w, a.id, { type: "DIVIDEND", date: "2026-01-07", grossAmount: "100" });
    await add(w, a.id, { type: "SPLIT", date: "2026-01-08", ratio: "2" });
    await upsertAssetPrice(userId, a.id, priceSchema.parse({ date: "2026-01-09", price: "60" }));
    await upsertFxRate(userId, upsertFxRateSchema.parse({ currency: "USD", date: "2026-01-01", rate: "16000" }));
    // satu transaksi yang ledger-nya sudah dihapus modul (soft delete) juga ikut
    const gone = (await add(w, a.id, buy("2026-01-10", "1", "100"))).transactions[0]!.id;
    await deleteInvestmentTransaction(userId, a.id, gone);

    await db.user.delete({ where: { id: userId } });
    expect(await db.investment.count({ where: { userId } })).toBe(0);
    expect(await db.investmentTransaction.count({ where: { userId } })).toBe(0);
    expect(await db.fxRate.count({ where: { userId } })).toBe(0);
    expect(await db.transaction.count({ where: { userId } })).toBe(0);
  });
});
