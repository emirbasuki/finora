import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as categoriesRoute from "@/app/api/v1/reports/categories/route";
import * as excelRoute from "@/app/api/v1/reports/excel/route";
import * as monthlyRoute from "@/app/api/v1/reports/monthly/route";
import * as netWorthRoute from "@/app/api/v1/reports/net-worth/route";
import * as pdfRoute from "@/app/api/v1/reports/pdf/route";
import * as transactionsRoute from "@/app/api/v1/reports/transactions/route";
import { addMonthsKey, monthKey, today, type DateOnly, type YearMonth } from "@/lib/dates";
import { catId, call, db, mkAccount, mkTx } from "../support/finance";
import { createAccount, createToken, deleteAccount, noParams, req, type TestAccount } from "../support/auth-helpers";

const NOW = today();
const CUR = monthKey(NOW);
const PREV = addMonthsKey(CUR, -1);
const day = (m: YearMonth, d: number) => `${m}-${String(d).padStart(2, "0")}` as DateOnly;
const accounts: string[] = [];
const A = {} as TestAccount;
const B = {} as TestAccount;
const EMPTY = {} as TestAccount;
let tokenReports = "";
let tokenReportsTx = "";
let tokenTxOnly = "";

const FORMULA_DESC = '=HYPERLINK("http://x","klik")';

async function binary(handler: unknown, path: string, actor: { cookie?: string; bearer?: string }) {
  const request = req(path, actor);
  const res = await (handler as (r: unknown, s: unknown) => Promise<Response>)(request, noParams);
  return { res, status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
}

async function workbook(path: string, actor: { cookie?: string; bearer?: string }) {
  const r = await binary(excelRoute.GET, path, actor);
  expect(r.status).toBe(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(r.bytes as unknown as ArrayBuffer);
  return { wb, res: r.res };
}

beforeAll(async () => {
  Object.assign(A, await createAccount("repa"));
  Object.assign(B, await createAccount("repb"));
  Object.assign(EMPTY, await createAccount("repe"));
  accounts.push(A.userId, B.userId, EMPTY.userId);

  const bank = (await mkAccount(A.userId, "BCA", { opening: "1000000", openingDate: day(PREV, 1) })).id;
  const xtq = (await mkAccount(A.userId, "Dompet XTQ", { currency: "XTQ" })).id;
  const gaji = await catId(A.userId, "Gaji");
  const makan = await catId(A.userId, "Makan di Luar", "Makanan & Minuman");
  const belanja = await catId(A.userId, "Belanja");
  await mkTx(A.userId, { type: "INCOME", accountId: bank, categoryId: gaji, amount: "5000000", date: day(PREV, 5), description: "Gaji" });
  await mkTx(A.userId, { type: "EXPENSE", accountId: bank, categoryId: makan, amount: "200000", date: day(PREV, 10), description: FORMULA_DESC });
  await mkTx(A.userId, { type: "INCOME", accountId: xtq, categoryId: gaji, amount: "50", date: day(PREV, 6), description: "Tanpa kurs" });
  for (const [i, amount] of ["10000", "20000", "30000", "40000"].entries()) {
    await mkTx(A.userId, { type: "EXPENSE", accountId: bank, categoryId: belanja, amount, date: day(CUR, 1), description: `Belanja ${i + 1}` });
  }

  const bankB = (await mkAccount(B.userId, "Bank B", { opening: "999000", openingDate: day(PREV, 1) })).id;
  await mkTx(B.userId, { type: "EXPENSE", accountId: bankB, categoryId: await catId(B.userId, "Belanja"), amount: "777", date: day(CUR, 1), description: "RAHASIA-B" });

  tokenReports = (await createToken(A.cookie, { scopes: ["reports:read"] })).token;
  tokenReportsTx = (await createToken(A.cookie, { scopes: ["reports:read", "transactions:read"] })).token;
  tokenTxOnly = (await createToken(A.cookie, { scopes: ["transactions:read"] })).token;
});

afterAll(async () => {
  for (const id of accounts) await deleteAccount(id);
  await db.$disconnect();
});

const span = `from=${PREV}&to=${CUR}`;

describe("GET /api/v1/reports/excel", () => {
  it("membuat xlsx: sheet, tipe sel, format angka, dan isi sesuai hitung manual", async () => {
    const { wb, res } = await workbook(`/api/v1/reports/excel?${span}`, { cookie: A.cookie });
    expect(res.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="finora-laporan-${PREV}_${CUR}.xlsx"`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Ringkasan", "Bulanan", "Kategori", "Net worth", "Transaksi"]);

    const monthly = wb.getWorksheet("Bulanan")!;
    const header = (monthly.getRow(1).values as ExcelJS.CellValue[]).slice(1);
    expect(header).toEqual(["Bulan", "Pemasukan", "Pengeluaran", "Arus kas bersih", "Saving rate", "Aset", "Liabilitas", "Net worth"]);
    expect(monthly.getRow(1).getCell(1).font?.bold).toBe(true);
    expect(monthly.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(monthly.autoFilter).toBeTruthy();

    const prev = monthly.getRow(2);
    const cur = monthly.getRow(3);
    expect(prev.getCell(1).value).toEqual(new Date(Date.UTC(Number(PREV.slice(0, 4)), Number(PREV.slice(5)) - 1, 1)));
    expect(prev.getCell(1).numFmt).toBe("[$-421]mmmm yyyy");
    for (const c of [2, 3, 4, 6, 7, 8]) {
      expect(typeof prev.getCell(c).value, `kolom ${c}`).toBe("number");
      expect(prev.getCell(c).numFmt).toBe("#,##0;-#,##0");
    }
    expect(prev.getCell(2).value).toBe(5_000_000);
    expect(prev.getCell(3).value).toBe(200_000);
    expect(prev.getCell(4).value).toBe(4_800_000);
    // saving rate = pecahan, bukan persen bulat
    expect(prev.getCell(5).value).toBeCloseTo(4_800_000 / 5_000_000, 6);
    expect(prev.getCell(5).numFmt).toBe("0.0%");
    expect(cur.getCell(3).value).toBe(100_000);
    // pemasukan 0 -> saving rate kosong
    expect(cur.getCell(5).value).toBeNull();

    // Σ pengeluaran sheet Kategori = Σ sheet Bulanan = manual
    const cats = wb.getWorksheet("Kategori")!;
    const headerCats = (cats.getRow(1).values as ExcelJS.CellValue[]).slice(1);
    expect(headerCats[0]).toBe("Jenis");
    expect(headerCats.at(-1)).toBe("Total");
    let expenseTotal = 0;
    cats.eachRow((row, n) => {
      if (n > 1 && row.getCell(1).value === "Pengeluaran") expenseTotal += row.getCell(headerCats.length).value as number;
    });
    expect(expenseTotal).toBe(300_000);
    expect((monthly.getCell("C2").value as number) + (monthly.getCell("C3").value as number)).toBe(expenseTotal);

    // Net worth: tanggal bertipe Date
    const nw = wb.getWorksheet("Net worth")!;
    expect(nw.getRow(2).getCell(1).value).toBeInstanceOf(Date);
    expect(nw.getRow(2).getCell(1).numFmt).toBe("dd/mm/yyyy");
    expect(typeof nw.getRow(2).getCell(4).value).toBe("number");
  });

  it("sheet Transaksi: deskripsi berawalan '=' tetap teks, jumlah number, tanpa kurs dikosongkan", async () => {
    const { wb } = await workbook(`/api/v1/reports/excel?${span}`, { cookie: A.cookie });
    const ws = wb.getWorksheet("Transaksi")!;
    let formulaRow: ExcelJS.Row | undefined;
    let noRateRow: ExcelJS.Row | undefined;
    ws.eachRow((row, n) => {
      if (n === 1) return;
      if (row.getCell(3).value === FORMULA_DESC) formulaRow = row;
      if (row.getCell(7).value === "XTQ") noRateRow = row;
    });
    expect(formulaRow).toBeDefined();
    expect(formulaRow!.getCell(3).type).toBe(ExcelJS.ValueType.String);
    expect(formulaRow!.getCell(3).formula).toBeUndefined();
    expect(formulaRow!.getCell(1).value).toBeInstanceOf(Date);
    expect(formulaRow!.getCell(8).value).toBe(-200_000);
    expect(formulaRow!.getCell(8).numFmt).toBe("#,##0;-#,##0");
    expect(formulaRow!.getCell(9).value).toBe(-200_000);

    expect(noRateRow!.getCell(8).value).toBe(50);
    expect(noRateRow!.getCell(8).numFmt).toBe("#,##0.00;-#,##0.00");
    expect(noRateRow!.getCell(9).value).toBeNull();

    // Ringkasan memuat catatan kurs yang hilang
    const summary = wb.getWorksheet("Ringkasan")!;
    const texts: string[] = [];
    summary.eachRow((row) => row.eachCell((c) => typeof c.value === "string" && texts.push(c.value)));
    expect(texts.some((t) => t.includes("XTQ"))).toBe(true);
    expect(texts).toContain("Saving rate");
  });

  it("sheet Transaksi hanya untuk sesi atau token dengan transactions:read", async () => {
    const reportsOnly = await workbook(`/api/v1/reports/excel?${span}`, { bearer: tokenReports });
    expect(reportsOnly.wb.worksheets.map((w) => w.name)).toEqual(["Ringkasan", "Bulanan", "Kategori", "Net worth"]);
    const both = await workbook(`/api/v1/reports/excel?${span}`, { bearer: tokenReportsTx });
    expect(both.wb.getWorksheet("Transaksi")).toBeDefined();
  });

  it("isolasi: user B tidak melihat data A dan sebaliknya", async () => {
    const { wb } = await workbook(`/api/v1/reports/excel?${span}`, { cookie: B.cookie });
    const all: string[] = [];
    wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((c) => all.push(String(c.value)))));
    expect(all.some((t) => t.includes("Gaji") || t.includes("HYPERLINK") || t.includes("Belanja 1"))).toBe(false);
    expect(all.some((t) => t.includes("RAHASIA-B"))).toBe(true);
    const a = await workbook(`/api/v1/reports/excel?${span}`, { cookie: A.cookie });
    const allA: string[] = [];
    a.wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((c) => allA.push(String(c.value)))));
    expect(allA.some((t) => t.includes("RAHASIA-B"))).toBe(false);
  });

  it("default 12 bulan; user tanpa data tetap menghasilkan berkas", async () => {
    const { wb } = await workbook("/api/v1/reports/excel", { cookie: EMPTY.cookie });
    expect(wb.getWorksheet("Bulanan")!.rowCount).toBe(13); // header + 12 bulan
  });

  it("401 / 403 / 400 / 422", async () => {
    expect((await binary(excelRoute.GET, `/api/v1/reports/excel?${span}`, {})).status).toBe(401);
    expect((await binary(excelRoute.GET, `/api/v1/reports/excel?${span}`, { bearer: tokenTxOnly })).status).toBe(403);
    expect((await binary(excelRoute.GET, `/api/v1/reports/excel?from=${CUR}&to=${PREV}`, { cookie: A.cookie })).status).toBe(400);
    expect((await binary(excelRoute.GET, `/api/v1/reports/excel?from=${addMonthsKey(CUR, -36)}&to=${CUR}`, { cookie: A.cookie })).status).toBe(400);
    expect((await binary(excelRoute.GET, `/api/v1/reports/excel?to=${addMonthsKey(CUR, 1)}`, { cookie: A.cookie })).status).toBe(400);
    expect((await binary(excelRoute.GET, "/api/v1/reports/excel?from=2026-13", { cookie: A.cookie })).status).toBe(422);
    // maksimum 36 bulan masih diterima
    expect((await binary(excelRoute.GET, `/api/v1/reports/excel?from=${addMonthsKey(CUR, -35)}&to=${CUR}`, { cookie: A.cookie })).status).toBe(200);
  });
});

describe("GET /api/v1/reports/pdf", () => {
  it("menghasilkan PDF sebagai unduhan", async () => {
    const r = await binary(pdfRoute.GET, `/api/v1/reports/pdf?month=${PREV}`, { cookie: A.cookie });
    expect(r.status).toBe(200);
    expect(r.res.headers.get("content-type")).toBe("application/pdf");
    expect(r.res.headers.get("content-disposition")).toBe(`attachment; filename="finora-laporan-${PREV}.pdf"`);
    expect(r.bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(r.bytes.length).toBeGreaterThan(2000);
  }, 60_000);

  it("user tanpa data dan token reports:read tidak error", async () => {
    const empty = await binary(pdfRoute.GET, "/api/v1/reports/pdf", { cookie: EMPTY.cookie });
    expect(empty.status).toBe(200);
    expect(empty.bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect((await binary(pdfRoute.GET, `/api/v1/reports/pdf?month=${CUR}`, { bearer: tokenReports })).status).toBe(200);
  }, 60_000);

  it("401 / 403 / 400 / 422", async () => {
    expect((await binary(pdfRoute.GET, "/api/v1/reports/pdf", {})).status).toBe(401);
    expect((await binary(pdfRoute.GET, "/api/v1/reports/pdf", { bearer: tokenTxOnly })).status).toBe(403);
    expect((await binary(pdfRoute.GET, `/api/v1/reports/pdf?month=${addMonthsKey(CUR, 1)}`, { cookie: A.cookie })).status).toBe(400);
    expect((await binary(pdfRoute.GET, "/api/v1/reports/pdf?month=2026-1", { cookie: A.cookie })).status).toBe(422);
  });
});

describe("dataset Power Query", () => {
  const readOnly = () => ({ bearer: tokenReports });

  it("monthly: JSON datar, uang string 4 desimal, rasio string 6 desimal", async () => {
    const r = await call(monthlyRoute.GET, `/api/v1/reports/monthly?${span}`, readOnly());
    expect(r.status).toBe(200);
    expect(r.res.headers.get("cache-control")).toBe("no-store");
    expect(r.data.nextCursor).toBeNull();
    expect(r.data.items).toHaveLength(2);
    expect(r.data.items[0]).toMatchObject({
      month: `${PREV}-01`,
      income: "5000000.0000",
      expense: "200000.0000",
      net: "4800000.0000",
      savingRate: "0.960000",
    });
    expect(r.data.items[1]).toMatchObject({ month: `${CUR}-01`, expense: "100000.0000", savingRate: null });
    const def = await call(monthlyRoute.GET, "/api/v1/reports/monthly", readOnly());
    expect(def.data.items).toHaveLength(12);
  });

  it("categories dan net-worth", async () => {
    const c = await call(categoriesRoute.GET, `/api/v1/reports/categories?${span}`, readOnly());
    expect(c.status).toBe(200);
    const makan = c.data.items.find((i: { category: string }) => i.category === "Makanan & Minuman");
    expect(makan).toMatchObject({ month: `${PREV}-01`, kind: "EXPENSE", amount: "200000.0000" });
    const nw = await call(netWorthRoute.GET, "/api/v1/reports/net-worth?range=1y", readOnly());
    expect(nw.status).toBe(200);
    expect(nw.data.items.at(-1)).toEqual(
      expect.objectContaining({ date: NOW, assets: expect.any(String), netWorth: expect.any(String), debtReceivable: expect.any(String) }),
    );
    expect((await call(netWorthRoute.GET, "/api/v1/reports/net-worth?range=2y", readOnly())).status).toBe(422);
  });

  it("monthly/categories/net-worth: 401, 403, 400, 422, token di query string tidak diterima", async () => {
    for (const [handler, url] of [
      [monthlyRoute.GET, "/api/v1/reports/monthly"],
      [categoriesRoute.GET, "/api/v1/reports/categories"],
      [netWorthRoute.GET, "/api/v1/reports/net-worth"],
    ] as const) {
      expect((await call(handler, url)).status, `${url} 401`).toBe(401);
      expect((await call(handler, `${url}?token=${tokenReports}`)).status, `${url} token di query`).toBe(401);
      expect((await call(handler, url, { bearer: tokenTxOnly })).status, `${url} 403`).toBe(403);
    }
    expect((await call(monthlyRoute.GET, `/api/v1/reports/monthly?from=${CUR}&to=${PREV}`, readOnly())).status).toBe(400);
    expect((await call(monthlyRoute.GET, `/api/v1/reports/monthly?from=${addMonthsKey(CUR, -120)}&to=${CUR}`, readOnly())).status).toBe(400);
    expect((await call(monthlyRoute.GET, `/api/v1/reports/monthly?to=${addMonthsKey(CUR, 1)}`, readOnly())).status).toBe(400);
    expect((await call(monthlyRoute.GET, "/api/v1/reports/monthly?from=abc", readOnly())).status).toBe(422);
    expect((await call(monthlyRoute.GET, `/api/v1/reports/monthly?from=${addMonthsKey(CUR, -119)}&to=${CUR}`, readOnly())).status).toBe(200);
  });

  it("isolasi: data user lain tidak muncul", async () => {
    const r = await call(monthlyRoute.GET, `/api/v1/reports/monthly?${span}`, { cookie: B.cookie });
    expect(r.data.items[1]).toMatchObject({ expense: "777.0000" });
    const e = await call(monthlyRoute.GET, `/api/v1/reports/monthly?${span}`, { cookie: EMPTY.cookie });
    expect(e.data.items.every((i: { income: string; expense: string }) => i.income === "0.0000" && i.expense === "0.0000")).toBe(true);
  });
});

describe("dataset transaksi (keyset cursor)", () => {
  const txAuth = () => ({ bearer: tokenReportsTx });
  const url = (extra = "") => `/api/v1/reports/transactions?from=${day(PREV, 1)}&to=${NOW}${extra}`;

  it("scope: butuh reports:read dan transactions:read; sesi diizinkan", async () => {
    expect((await call(transactionsRoute.GET, url())).status).toBe(401);
    expect((await call(transactionsRoute.GET, url(), { bearer: tokenReports })).status).toBe(403);
    expect((await call(transactionsRoute.GET, url(), { bearer: tokenTxOnly })).status).toBe(403);
    expect((await call(transactionsRoute.GET, `${url()}&token=${tokenReportsTx}`)).status).toBe(401);
    expect((await call(transactionsRoute.GET, url(), txAuth())).status).toBe(200);
    expect((await call(transactionsRoute.GET, url(), { cookie: A.cookie })).status).toBe(200);
  });

  it("bentuk baris dan konversi mata uang dasar", async () => {
    const r = await call(transactionsRoute.GET, url(), txAuth());
    const rows = r.data.items as Record<string, string | null>[];
    expect(r.data.nextCursor).toBeNull();
    const makan = rows.find((i) => i.description === FORMULA_DESC)!;
    expect(makan).toMatchObject({
      date: day(PREV, 10),
      type: "EXPENSE",
      account: "BCA",
      category: "Makan di Luar",
      parentCategory: "Makanan & Minuman",
      currency: "IDR",
      amount: "-200000.0000",
      amountBase: "-200000.0000",
    });
    expect(rows.find((i) => i.currency === "XTQ")!.amountBase).toBeNull();
    const dates = rows.map((i) => i.date as string);
    expect(dates).toEqual([...dates].sort());
  });

  it("pagination limit kecil: tanpa duplikat dan tanpa terlewat, termasuk entry bertanggal sama", async () => {
    const full = await call(transactionsRoute.GET, url("&limit=5000"), txAuth());
    const expected = (full.data.items as { entryId: string }[]).map((i) => i.entryId);
    expect(expected.length).toBeGreaterThanOrEqual(8);
    // 4 entry belanja jatuh di tanggal yang sama (awal bulan ini); limit 3 memotong di tengahnya
    for (const limit of [1, 2, 3, 5]) {
      const got: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const r: Awaited<ReturnType<typeof call>> = await call(transactionsRoute.GET, url(`&limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`), txAuth());
        expect(r.status).toBe(200);
        expect(r.data.items.length).toBeLessThanOrEqual(limit);
        got.push(...r.data.items.map((i: { entryId: string }) => i.entryId));
        cursor = r.data.nextCursor;
        pages++;
        expect(pages).toBeLessThan(100);
      } while (cursor);
      expect(got, `limit ${limit}`).toEqual(expected);
      expect(new Set(got).size).toBe(got.length);
    }
  });

  it("isolasi: user lain hanya melihat datanya", async () => {
    const r = await call(transactionsRoute.GET, url(), { cookie: B.cookie });
    const desc = (r.data.items as { description: string }[]).map((i) => i.description);
    expect(desc).toContain("RAHASIA-B");
    expect(desc).not.toContain("Gaji");
    const e = await call(transactionsRoute.GET, url(), { cookie: EMPTY.cookie });
    expect(e.data).toEqual(expect.objectContaining({ items: [], nextCursor: null }));
  });

  it("batas: cursor rusak 400, rentang terbalik/lebih dari 10 tahun 400, limit di luar 1..5000 422", async () => {
    expect((await call(transactionsRoute.GET, url("&cursor=bukan-cursor"), txAuth())).status).toBe(400);
    const forged = Buffer.from(JSON.stringify(["2026-01-01", "bukan-uuid"])).toString("base64url");
    expect((await call(transactionsRoute.GET, url(`&cursor=${forged}`), txAuth())).status).toBe(400);
    expect((await call(transactionsRoute.GET, `/api/v1/reports/transactions?from=${NOW}&to=${day(PREV, 1)}`, txAuth())).status).toBe(400);
    expect((await call(transactionsRoute.GET, "/api/v1/reports/transactions?from=2010-01-01&to=2026-01-01", txAuth())).status).toBe(400);
    expect((await call(transactionsRoute.GET, url("&limit=0"), txAuth())).status).toBe(422);
    expect((await call(transactionsRoute.GET, url("&limit=5001"), txAuth())).status).toBe(422);
    expect((await call(transactionsRoute.GET, "/api/v1/reports/transactions?from=2026-1-1", txAuth())).status).toBe(422);
    expect((await call(transactionsRoute.GET, url("&limit=5000"), txAuth())).status).toBe(200);
  });
});
