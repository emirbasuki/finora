import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as budgetIdRoute from "@/app/api/v1/budgets/[id]/route";
import * as budgetsRoute from "@/app/api/v1/budgets/route";
import { addDays, startOfMonth, today } from "@/lib/dates";
import { money } from "@/lib/money";
import { evaluateBudgetAlerts, createBudget, deleteBudget, getBudgetProgress, listBudgetProgress, setBudgetArchived, updateBudget } from "@/server/modules/budgets/budgets.service";
import { budgetInputSchema } from "@/server/modules/budgets/budgets.schema";
import { writeLedgerTransaction } from "@/server/modules/ledger/write";
import { deleteTransaction } from "@/server/modules/transactions/transactions.service";
import { createAccount, createToken, deleteAccount, type TestAccount } from "../support/auth-helpers";
import { catchError } from "../support/factories";
import { balance, call, catId, d, db, makeUser, mkAccount, mkTx, removeUsers, sysCatId } from "../support/finance";

const users: string[] = [];
const accountsToDelete: string[] = [];
const FX = "XTS";
const m = (n: number) => n.toFixed(4);

const cleanFx = () => db.fxRate.deleteMany({ where: { baseCurrency: FX } });
beforeAll(cleanFx);
afterAll(async () => {
  await cleanFx();
  await removeUsers(users);
  for (const id of accountsToDelete) await deleteAccount(id);
  await db.$disconnect();
});

async function world(label = "bud") {
  const userId = await makeUser(label);
  users.push(userId);
  const bank = (await mkAccount(userId, "BCA", { opening: "50000000", openingDate: "2020-01-01" })).id;
  const savings = (await mkAccount(userId, "Tabungan", { type: "SAVINGS", opening: "0", openingDate: "2020-01-01" })).id;
  return {
    userId,
    bank,
    savings,
    food: await catId(userId, "Makanan & Minuman"),
    eatOut: await catId(userId, "Makan di Luar", "Makanan & Minuman"),
    coffee: await catId(userId, "Kopi & Jajan", "Makanan & Minuman"),
    fun: await catId(userId, "Hiburan"),
    fee: await sysCatId(userId, "BANK_FEE"),
    salary: await catId(userId, "Gaji"),
  };
}
type World = Awaited<ReturnType<typeof world>>;

const input = (cats: { categoryId: string; amount?: string }[], extra: Record<string, unknown> = {}) =>
  budgetInputSchema.parse({
    name: "Bulanan",
    periodType: "MONTHLY",
    startDate: "2026-03-01",
    amount: "1000000",
    categories: cats,
    ...extra,
  });

const expense = (w: World, categoryId: string, amount: string, date: string, extra: Record<string, unknown> = {}) =>
  mkTx(w.userId, { type: "EXPENSE", accountId: w.bank, categoryId, amount, date, ...extra });

const REF = d("2026-03-15");

describe("perhitungan terpakai", () => {
  it("subkategori ikut dihitung saat induk dipilih; kategori lain tidak", async () => {
    const w = await world();
    await expense(w, w.eatOut, "100000", "2026-03-05");
    await expense(w, w.coffee, "50000", "2026-03-06");
    await expense(w, w.food, "25000", "2026-03-07"); // induk sendiri
    await expense(w, w.fun, "999000", "2026-03-08"); // di luar budget
    const b = await createBudget(w.userId, input([{ categoryId: w.food }]));
    const p = await getBudgetProgress(w.userId, b.id, REF);
    expect(p.spent).toBe(m(175000));
    expect(p.remaining).toBe(m(825000));
    expect(p.ratio).toBe(0.175);
    expect(p.status).toBe("OK");
    expect(p.period).toEqual({ start: "2026-03-01", end: "2026-03-31", phase: "ACTIVE" });
  });

  it("memilih subkategori saja tidak menghitung saudara/induknya", async () => {
    const w = await world();
    await expense(w, w.eatOut, "100000", "2026-03-05");
    await expense(w, w.coffee, "50000", "2026-03-06");
    const b = await createBudget(w.userId, input([{ categoryId: w.eatOut }]));
    expect((await getBudgetProgress(w.userId, b.id, REF)).spent).toBe(m(100000));
  });

  it("refund mengurangi terpakai", async () => {
    const w = await world();
    await expense(w, w.fun, "300000", "2026-03-05");
    await expense(w, w.fun, "100000", "2026-03-06", { isRefund: true });
    const b = await createBudget(w.userId, input([{ categoryId: w.fun }]));
    expect((await getBudgetProgress(w.userId, b.id, REF)).spent).toBe(m(200000));
  });

  it("transaksi terhapus tidak dihitung", async () => {
    const w = await world();
    await expense(w, w.fun, "300000", "2026-03-05");
    const gone = await expense(w, w.fun, "200000", "2026-03-06");
    const b = await createBudget(w.userId, input([{ categoryId: w.fun }]));
    expect((await getBudgetProgress(w.userId, b.id, REF)).spent).toBe(m(500000));
    await deleteTransaction(w.userId, gone.transaction.id);
    expect((await getBudgetProgress(w.userId, b.id, REF)).spent).toBe(m(300000));
  });

  it("TRANSFER, ADJUSTMENT, DEBT, dan INCOME tidak dihitung", async () => {
    const w = await world();
    await mkTx(w.userId, { type: "TRANSFER", fromAccountId: w.bank, toAccountId: w.savings, amount: "400000", date: "2026-03-05" });
    await mkTx(w.userId, { type: "ADJUSTMENT", accountId: w.bank, amount: "-70000", date: "2026-03-06" });
    await mkTx(w.userId, { type: "INCOME", accountId: w.bank, categoryId: w.salary, amount: "500000", date: "2026-03-07" });
    await db.$transaction((tx) =>
      writeLedgerTransaction(tx, {
        userId: w.userId,
        type: "DEBT",
        date: d("2026-03-08"),
        description: "Pinjaman",
        source: "MANUAL",
        entries: [{ accountId: w.bank, categoryId: null, amount: money("300000") }],
      }),
    );
    await expense(w, w.fun, "10000", "2026-03-09");
    const b = await createBudget(w.userId, input([{ categoryId: w.fun }, { categoryId: w.fee }]));
    expect((await getBudgetProgress(w.userId, b.id, REF)).spent).toBe(m(10000));
  });

  it("biaya transfer ikut terhitung bila BANK_FEE dicakup", async () => {
    const w = await world();
    await mkTx(w.userId, { type: "TRANSFER", fromAccountId: w.bank, toAccountId: w.savings, amount: "400000", fee: "2500", date: "2026-03-05" });
    const withFee = await createBudget(w.userId, input([{ categoryId: w.fee }]));
    const without = await createBudget(w.userId, input([{ categoryId: w.fun }]));
    expect((await getBudgetProgress(w.userId, withFee.id, REF)).spent).toBe(m(2500));
    expect((await getBudgetProgress(w.userId, without.id, REF)).spent).toBe(m(0));
  });

  it("batas periode inklusif; tanggal sehari di luar tidak dihitung", async () => {
    const w = await world();
    await expense(w, w.fun, "1000", "2026-02-28");
    await expense(w, w.fun, "2000", "2026-03-01");
    await expense(w, w.fun, "4000", "2026-03-31");
    await expense(w, w.fun, "8000", "2026-04-01");
    const b = await createBudget(w.userId, input([{ categoryId: w.fun }]));
    expect((await getBudgetProgress(w.userId, b.id, d("2026-03-20"))).spent).toBe(m(6000));
    expect((await getBudgetProgress(w.userId, b.id, d("2026-04-10"))).spent).toBe(m(8000));
  });

  it("budget bulanan tanggal 25: periode melintasi bulan", async () => {
    const w = await world();
    await expense(w, w.fun, "1000", "2026-03-24");
    await expense(w, w.fun, "2000", "2026-03-25");
    await expense(w, w.fun, "4000", "2026-04-24");
    await expense(w, w.fun, "8000", "2026-04-25");
    const b = await createBudget(w.userId, input([{ categoryId: w.fun }], { startDate: "2026-03-25" }));
    const p = await getBudgetProgress(w.userId, b.id, d("2026-04-10"));
    expect(p.period.start).toBe("2026-03-25");
    expect(p.period.end).toBe("2026-04-24");
    expect(p.spent).toBe(m(6000));
  });

  it("limit per kategori: terpakai dan status per baris", async () => {
    const w = await world();
    await expense(w, w.eatOut, "150000", "2026-03-05");
    await expense(w, w.fun, "10000", "2026-03-05");
    const b = await createBudget(w.userId, input([{ categoryId: w.food, amount: "100000" }, { categoryId: w.fun }]));
    const p = await getBudgetProgress(w.userId, b.id, REF);
    const food = p.categories.find((c) => c.categoryId === w.food)!;
    const fun = p.categories.find((c) => c.categoryId === w.fun)!;
    expect(food).toMatchObject({ limit: m(100000), spent: m(150000), remaining: m(-50000), status: "EXCEEDED" });
    expect(fun).toMatchObject({ limit: null, spent: m(10000), status: null });
    expect(p.spent).toBe(m(160000));
  });

  it("kurs XTS dikonversi per tanggal transaksi; tanpa kurs masuk missingRates", async () => {
    const w = await world();
    await db.fxRate.createMany({
      data: [
        { userId: w.userId, baseCurrency: FX, quoteCurrency: "IDR", rate: "10", asOfDate: new Date("2026-03-01T00:00:00Z") },
        { userId: w.userId, baseCurrency: FX, quoteCurrency: "IDR", rate: "20", asOfDate: new Date("2026-03-10T00:00:00Z") },
      ],
    });
    const usd = (await mkAccount(w.userId, "Dompet XTS", { currency: FX, opening: "1000", openingDate: "2020-01-01" })).id;
    await mkTx(w.userId, { type: "EXPENSE", accountId: usd, categoryId: w.fun, amount: "5", date: "2026-03-05" }); // 5 x 10
    await mkTx(w.userId, { type: "EXPENSE", accountId: usd, categoryId: w.fun, amount: "7", date: "2026-03-12" }); // 7 x 20
    await expense(w, w.fun, "1000", "2026-03-13");
    const b = await createBudget(w.userId, input([{ categoryId: w.fun }]));
    const p = await getBudgetProgress(w.userId, b.id, REF);
    expect(p.spent).toBe(m(50 + 140 + 1000));
    expect(p.missingRates).toEqual([]);

    const xtx = (await mkAccount(w.userId, "Dompet XTX", { currency: "XTX", opening: "100", openingDate: "2020-01-01" })).id;
    await mkTx(w.userId, { type: "EXPENSE", accountId: xtx, categoryId: w.fun, amount: "3", date: "2026-03-14" });
    const p2 = await getBudgetProgress(w.userId, b.id, REF);
    expect(p2.missingRates).toEqual(["XTX"]);
    expect(p2.spent).toBe(m(1190));
  });

  it("UPCOMING dan ENDED", async () => {
    const w = await world();
    await expense(w, w.fun, "5000", "2026-03-05");
    const b = await createBudget(w.userId, input([{ categoryId: w.fun }], { endDate: "2026-03-20" }));
    expect((await getBudgetProgress(w.userId, b.id, d("2026-02-10"))).period).toEqual({ start: "2026-03-01", end: "2026-03-20", phase: "UPCOMING" });
    const ended = await getBudgetProgress(w.userId, b.id, d("2026-09-01"));
    expect(ended.period).toEqual({ start: "2026-03-01", end: "2026-03-20", phase: "ENDED" });
    expect(ended.spent).toBe(m(5000));
    expect(ended.nextDate).toBeNull();
  });
});

describe("validasi & CRUD", () => {
  it("kategori milik user lain ditolak (404)", async () => {
    const a = await world("bud-a");
    const b = await world("bud-b");
    expect(await catchError(() => createBudget(a.userId, input([{ categoryId: b.fun }])))).toMatchObject({ code: "NOT_FOUND" });
  });

  it("induk dan anak bersamaan ditolak; kategori pemasukan ditolak", async () => {
    const w = await world();
    expect(await catchError(() => createBudget(w.userId, input([{ categoryId: w.food }, { categoryId: w.eatOut }])))).toMatchObject({
      code: "VALIDATION_ERROR",
    });
    expect(await catchError(() => createBudget(w.userId, input([{ categoryId: w.salary }])))).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("ambang default dari profil bila tidak diisi; update mengganti kategori; arsip dan hapus", async () => {
    const w = await world();
    await db.userProfile.update({ where: { userId: w.userId }, data: { budgetAlertThresholdPct: 65 } });
    const b = await createBudget(w.userId, input([{ categoryId: w.fun }]));
    expect(b.alertThresholdPct).toBe(65);

    const updated = await updateBudget(w.userId, b.id, input([{ categoryId: w.food, amount: "200000" }], { name: "Baru", alertThresholdPct: 90 }));
    expect(updated.name).toBe("Baru");
    expect(updated.alertThresholdPct).toBe(90);
    expect(updated.categories.map((c) => c.categoryId)).toEqual([w.food]);

    await setBudgetArchived(w.userId, b.id, true);
    expect((await listBudgetProgress(w.userId, { ref: REF })).map((x) => x.id)).not.toContain(b.id);
    expect((await listBudgetProgress(w.userId, { ref: REF, includeArchived: true })).map((x) => x.id)).toContain(b.id);
    await setBudgetArchived(w.userId, b.id, false);
    expect((await listBudgetProgress(w.userId, { ref: REF })).map((x) => x.id)).toContain(b.id);

    await deleteBudget(w.userId, b.id);
    expect(await db.budgetCategory.count({ where: { budgetId: b.id } })).toBe(0);
    expect(await catchError(() => getBudgetProgress(w.userId, b.id))).toMatchObject({ code: "NOT_FOUND" });
  });

  it("isolasi user: budget milik orang lain tidak terlihat", async () => {
    const a = await world("bud-iso-a");
    const b = await world("bud-iso-b");
    const mine = await createBudget(a.userId, input([{ categoryId: a.fun }]));
    expect(await catchError(() => getBudgetProgress(b.userId, mine.id))).toMatchObject({ code: "NOT_FOUND" });
    expect(await catchError(() => deleteBudget(b.userId, mine.id))).toMatchObject({ code: "NOT_FOUND" });
    expect(await listBudgetProgress(b.userId, { ref: REF })).toEqual([]);
  });
});

describe("peringatan budget", () => {
  const thisMonth = () => startOfMonth(today());
  const notifs = (userId: string, type: "BUDGET_WARNING" | "BUDGET_EXCEEDED") => db.notification.count({ where: { userId, type } });

  it("WARNING lalu EXCEEDED lewat hook transaksi, tanpa duplikat", async () => {
    const w = await world();
    const b = await createBudget(w.userId, input([{ categoryId: w.fun }], { startDate: thisMonth(), amount: "1000000", alertThresholdPct: 80 }));
    const t = today();

    await expense(w, w.fun, "700000", t);
    expect(await notifs(w.userId, "BUDGET_WARNING")).toBe(0);

    await expense(w, w.fun, "100000", t); // 80%
    expect(await notifs(w.userId, "BUDGET_WARNING")).toBe(1);
    const warn = await db.notification.findFirstOrThrow({ where: { userId: w.userId, type: "BUDGET_WARNING" } });
    expect(warn.dedupeKey).toBe(`budget:${b.id}:${thisMonth()}:warning`);
    expect(warn.data).toMatchObject({ budgetId: b.id });

    await expense(w, w.fun, "1000", t); // masih WARNING: tidak dobel
    expect(await notifs(w.userId, "BUDGET_WARNING")).toBe(1);
    expect(await notifs(w.userId, "BUDGET_EXCEEDED")).toBe(0);

    await expense(w, w.fun, "200000", t); // > 100%
    expect(await notifs(w.userId, "BUDGET_EXCEEDED")).toBe(1);
    await expense(w, w.fun, "5000", t);
    expect(await notifs(w.userId, "BUDGET_EXCEEDED")).toBe(1);
    expect(await evaluateBudgetAlerts(w.userId)).toBe(0); // idempoten
  });

  it("langsung melewati 100%: hanya EXCEEDED; batas kategori melebihi memberi notifikasi sendiri", async () => {
    const w = await world();
    await createBudget(
      w.userId,
      input([{ categoryId: w.fun, amount: "100000" }, { categoryId: w.food }], { startDate: thisMonth(), amount: "1000000" }),
    );
    await expense(w, w.food, "1500000", today());
    expect(await notifs(w.userId, "BUDGET_WARNING")).toBe(0);
    expect(await notifs(w.userId, "BUDGET_EXCEEDED")).toBe(1);

    await expense(w, w.fun, "150000", today());
    const exceeded = await db.notification.findMany({ where: { userId: w.userId, type: "BUDGET_EXCEEDED" } });
    expect(exceeded).toHaveLength(2);
    expect(exceeded.some((n) => n.title.includes("Hiburan"))).toBe(true);
  });

  it("transaksi di luar periode berjalan tidak memicu; evaluasi job memakai tanggal acuan", async () => {
    const w = await world();
    await createBudget(w.userId, input([{ categoryId: w.fun }], { startDate: thisMonth(), amount: "100" }));
    await expense(w, w.fun, "5000", addDays(thisMonth(), -5)); // bulan lalu
    expect(await notifs(w.userId, "BUDGET_EXCEEDED")).toBe(0);
    // Job harian mengevaluasi periode berjalan tanpa batasan tanggal terdampak.
    await expense(w, w.fun, "5000", today());
    expect(await notifs(w.userId, "BUDGET_EXCEEDED")).toBe(1);
  });

  it("budget yang diarsipkan tidak memberi peringatan", async () => {
    const w = await world();
    const b = await createBudget(w.userId, input([{ categoryId: w.fun }], { startDate: thisMonth(), amount: "100" }));
    await setBudgetArchived(w.userId, b.id, true);
    await expense(w, w.fun, "5000", today());
    expect(await notifs(w.userId, "BUDGET_EXCEEDED")).toBe(0);
    expect(await balance(w.userId, w.bank)).toBe(m(50000000 - 5000));
  });
});

describe("API budgets", () => {
  let A: TestAccount;
  let B: TestAccount;
  let readToken = "";
  let otherScopeToken = "";
  let fun = "";

  beforeAll(async () => {
    A = await createAccount("bud-api-a");
    B = await createAccount("bud-api-b");
    accountsToDelete.push(A.userId, B.userId);
    fun = await catId(A.userId, "Hiburan");
    readToken = (await createToken(A.cookie, { scopes: ["planning:read"] })).token;
    otherScopeToken = (await createToken(A.cookie, { scopes: ["reports:read"] })).token;
    expect(readToken).not.toBe("");
  });

  const body = () => ({ name: "API", periodType: "MONTHLY", startDate: "2026-03-01", amount: "500000", categories: [{ categoryId: fun }] });

  it("POST/GET/PATCH/DELETE dengan sesi", async () => {
    const post = await call(budgetsRoute.POST, "/api/v1/budgets", { method: "POST", cookie: A.cookie, body: body() });
    expect(post.status).toBe(201);
    expect(post.data.amount).toBe(m(500000));
    const id = post.data.id as string;

    const get = await call(budgetIdRoute.GET, `/api/v1/budgets/${id}?date=2026-03-10`, { cookie: A.cookie, id });
    expect(get.status).toBe(200);
    expect(get.data.period.start).toBe("2026-03-01");

    const patch = await call(budgetIdRoute.PATCH, `/api/v1/budgets/${id}`, {
      method: "PATCH",
      cookie: A.cookie,
      id,
      body: { ...body(), name: "Diubah" },
    });
    expect(patch.status).toBe(200);
    expect(patch.data.name).toBe("Diubah");

    expect((await call(budgetIdRoute.GET, `/api/v1/budgets/${id}`, { cookie: B.cookie, id })).status).toBe(404);
    expect((await call(budgetIdRoute.DELETE, `/api/v1/budgets/${id}`, { method: "DELETE", cookie: B.cookie, id })).status).toBe(404);
    expect((await call(budgetIdRoute.DELETE, `/api/v1/budgets/${id}`, { method: "DELETE", cookie: A.cookie, id })).status).toBe(204);
  });

  it("validasi: 422 untuk payload salah, 401 tanpa login", async () => {
    const bad = await call(budgetsRoute.POST, "/api/v1/budgets", { method: "POST", cookie: A.cookie, body: { ...body(), categories: [] } });
    expect(bad.status).toBe(422);
    expect((await call(budgetsRoute.GET, "/api/v1/budgets")).status).toBe(401);
  });

  it("token planning:read: GET 200, POST ditolak; scope lain 403", async () => {
    await call(budgetsRoute.POST, "/api/v1/budgets", { method: "POST", cookie: A.cookie, body: body() });
    const list = await call(budgetsRoute.GET, "/api/v1/budgets?date=2026-03-10", { bearer: readToken });
    expect(list.status).toBe(200);
    expect(list.data.items.length).toBeGreaterThan(0);
    expect(list.data.items.every((x: { currency: string }) => x.currency === "IDR")).toBe(true);
    // Mutasi hanya untuk sesi: token (apa pun scope-nya) tidak diterima sebagai kredensial.
    expect((await call(budgetsRoute.POST, "/api/v1/budgets", { method: "POST", bearer: readToken, body: body() })).status).toBe(401);
    expect((await call(budgetsRoute.GET, "/api/v1/budgets", { bearer: otherScopeToken })).status).toBe(403);
    // user B tidak melihat budget A
    expect((await call(budgetsRoute.GET, "/api/v1/budgets", { cookie: B.cookie })).data.items).toEqual([]);
  });
});
