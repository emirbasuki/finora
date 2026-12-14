import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as goalIdRoute from "@/app/api/v1/goals/[id]/route";
import * as contributionIdRoute from "@/app/api/v1/goals/[id]/contributions/[contributionId]/route";
import * as contributionsRoute from "@/app/api/v1/goals/[id]/contributions/route";
import * as goalsRoute from "@/app/api/v1/goals/route";
import * as txIdRoute from "@/app/api/v1/transactions/[id]/route";
import { contributionSchema, createGoalSchema, updateGoalSchema } from "@/server/modules/goals/goals.schema";
import {
  addContribution,
  createGoal,
  deleteContribution,
  deleteGoal,
  getGoal,
  listGoals,
  updateGoal,
} from "@/server/modules/goals/goals.service";
import { createAccount, createToken, deleteAccount, req, type TestAccount } from "../support/auth-helpers";
import { catchError } from "../support/factories";
import { balance, call, db, liveTxCount, makeUser, mkAccount, removeUsers } from "../support/finance";

const users: string[] = [];
const accountsToDelete: string[] = [];
const FX = "XTS";
const m = (n: number) => n.toFixed(4);

afterAll(async () => {
  await removeUsers(users);
  for (const id of accountsToDelete) await deleteAccount(id);
  await db.$disconnect();
});

async function world(label = "goal") {
  const userId = await makeUser(label);
  users.push(userId);
  const bank = (await mkAccount(userId, "BCA", { opening: "10000000", openingDate: "2020-01-01" })).id;
  const savings = (await mkAccount(userId, "Tabungan Darurat", { type: "SAVINGS", opening: "0", openingDate: "2020-01-01" })).id;
  return { userId, bank, savings };
}
type World = Awaited<ReturnType<typeof world>>;

const newGoal = (w: World, extra: Record<string, unknown> = {}) =>
  createGoal(w.userId, createGoalSchema.parse({ name: "Liburan", targetAmount: "1000000", linkedAccountId: w.savings, ...extra }));

const contribute = (w: World, goalId: string, raw: Record<string, unknown>) =>
  addContribution(w.userId, goalId, contributionSchema.parse({ date: "2026-06-01", ...raw }));

const notifCount = (userId: string, type: "GOAL_ACHIEVED") => db.notification.count({ where: { userId, type } });

describe("kontribusi", () => {
  it("dengan transfer: setoran memindahkan saldo kedua akun, penarikan membaliknya", async () => {
    const w = await world();
    const g = await newGoal(w);
    const dep = await contribute(w, g.id, { direction: "DEPOSIT", amount: "400000", withTransfer: true, counterAccountId: w.bank });
    expect(dep.collected).toBe(m(400000));
    expect(await balance(w.userId, w.bank)).toBe(m(9600000));
    expect(await balance(w.userId, w.savings)).toBe(m(400000));

    const row = await db.savingsContribution.findFirstOrThrow({ where: { goalId: g.id } });
    expect(row.transactionId).not.toBeNull();
    const tx = await db.transaction.findUniqueOrThrow({ where: { id: row.transactionId! }, include: { entries: true } });
    expect(tx.type).toBe("TRANSFER");
    expect(tx.idempotencyKey).toBe(`goal:${row.id}`);
    expect(tx.deletedAt).toBeNull();

    const wd = await contribute(w, g.id, { direction: "WITHDRAWAL", amount: "150000", withTransfer: true, counterAccountId: w.bank });
    expect(wd.collected).toBe(m(250000));
    expect(await balance(w.userId, w.bank)).toBe(m(9750000));
    expect(await balance(w.userId, w.savings)).toBe(m(250000));
  });

  it("tanpa transfer: hanya pencatatan, ledger tidak tersentuh", async () => {
    const w = await world();
    const g = await newGoal(w);
    const before = await liveTxCount(w.userId);
    const r = await contribute(w, g.id, { direction: "DEPOSIT", amount: "300000" });
    expect(r.collected).toBe(m(300000));
    expect(r.contributions[0]).toMatchObject({ amount: m(300000), hasTransfer: false, date: "2026-06-01" });
    expect(await liveTxCount(w.userId)).toBe(before);
    expect(await balance(w.userId, w.bank)).toBe(m(10000000));
    expect(await balance(w.userId, w.savings)).toBe(m(0));
  });

  it("tujuan tanpa akun tertaut tidak bisa membuat transfer; akun lawan harus valid", async () => {
    const w = await world();
    const loose = await newGoal(w, { linkedAccountId: null });
    expect(
      await catchError(() => contribute(w, loose.id, { direction: "DEPOSIT", amount: "1000", withTransfer: true, counterAccountId: w.bank })),
    ).toMatchObject({ code: "VALIDATION_ERROR" });

    const g = await newGoal(w);
    // akun lawan = akun tertaut
    expect(
      await catchError(() => contribute(w, g.id, { direction: "DEPOSIT", amount: "1000", withTransfer: true, counterAccountId: w.savings })),
    ).toMatchObject({ code: "VALIDATION_ERROR" });
    // akun milik user lain
    const other = await world("goal-other");
    expect(
      await catchError(() => contribute(w, g.id, { direction: "DEPOSIT", amount: "1000", withTransfer: true, counterAccountId: other.bank })),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect((await getGoal(w.userId, g.id)).collected).toBe(m(0));
  });

  it("penarikan melebihi terkumpul ditolak (tanpa efek samping)", async () => {
    const w = await world();
    const g = await newGoal(w);
    await contribute(w, g.id, { direction: "DEPOSIT", amount: "100000" });
    const before = await liveTxCount(w.userId);
    expect(
      await catchError(() =>
        contribute(w, g.id, { direction: "WITHDRAWAL", amount: "100001", withTransfer: true, counterAccountId: w.bank }),
      ),
    ).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await liveTxCount(w.userId)).toBe(before);
    // tepat sama dengan terkumpul boleh
    expect((await contribute(w, g.id, { direction: "WITHDRAWAL", amount: "100000" })).collected).toBe(m(0));
  });

  it("transfer gagal (mata uang akun lawan berbeda) membatalkan kontribusi sekaligus", async () => {
    await db.fxRate.deleteMany({ where: { baseCurrency: FX } });
    const w = await world();
    const g = await newGoal(w);
    const usd = (await mkAccount(w.userId, "Dompet XTS", { currency: FX, opening: "100", openingDate: "2020-01-01" })).id;
    expect(
      await catchError(() => contribute(w, g.id, { direction: "DEPOSIT", amount: "1000", withTransfer: true, counterAccountId: usd })),
    ).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await db.savingsContribution.count({ where: { goalId: g.id } })).toBe(0);
  });
});

describe("status otomatis", () => {
  it("ACHIEVED saat target tercapai (satu notifikasi), kembali ACTIVE bila turun, tanpa notifikasi ganda", async () => {
    const w = await world();
    const g = await newGoal(w);
    expect((await contribute(w, g.id, { direction: "DEPOSIT", amount: "600000" })).status).toBe("ACTIVE");
    expect(await notifCount(w.userId, "GOAL_ACHIEVED")).toBe(0);

    const done = await contribute(w, g.id, { direction: "DEPOSIT", amount: "400000" });
    expect(done.status).toBe("ACHIEVED");
    expect(done.achievedAt).not.toBeNull();
    expect(done.ratio).toBe(1);
    expect(await notifCount(w.userId, "GOAL_ACHIEVED")).toBe(1);
    const n = await db.notification.findFirstOrThrow({ where: { userId: w.userId, type: "GOAL_ACHIEVED" } });
    expect(n.dedupeKey).toBe(`goal:${g.id}:achieved`);
    expect(n.data).toMatchObject({ href: "/goals" });

    const down = await contribute(w, g.id, { direction: "WITHDRAWAL", amount: "100000" });
    expect(down.status).toBe("ACTIVE");
    expect(down.achievedAt).toBeNull();

    expect((await contribute(w, g.id, { direction: "DEPOSIT", amount: "100000" })).status).toBe("ACHIEVED");
    expect(await notifCount(w.userId, "GOAL_ACHIEVED")).toBe(1);
  });

  it("mengubah target menyelaraskan status; CANCELLED manual tidak menerima kontribusi dan bisa dibuka lagi", async () => {
    const w = await world();
    const g = await newGoal(w);
    await contribute(w, g.id, { direction: "DEPOSIT", amount: "500000" });
    expect((await updateGoal(w.userId, g.id, updateGoalSchema.parse({ targetAmount: "400000" }))).status).toBe("ACHIEVED");
    expect((await updateGoal(w.userId, g.id, updateGoalSchema.parse({ targetAmount: "900000" }))).status).toBe("ACTIVE");

    expect((await updateGoal(w.userId, g.id, updateGoalSchema.parse({ status: "CANCELLED" }))).status).toBe("CANCELLED");
    expect(await catchError(() => contribute(w, g.id, { direction: "DEPOSIT", amount: "1000" }))).toMatchObject({ code: "CONFLICT" });
    expect((await updateGoal(w.userId, g.id, updateGoalSchema.parse({ status: "ACTIVE" }))).status).toBe("ACTIVE");
    expect((await contribute(w, g.id, { direction: "DEPOSIT", amount: "1000" })).collected).toBe(m(501000));
  });
});

describe("hapus kontribusi", () => {
  it("soft-delete transfer, saldo kembali, status kembali ACTIVE", async () => {
    const w = await world();
    const g = await newGoal(w);
    const done = await contribute(w, g.id, { direction: "DEPOSIT", amount: "1000000", withTransfer: true, counterAccountId: w.bank });
    expect(done.status).toBe("ACHIEVED");
    const contributionId = done.contributions[0]!.id;
    const row = await db.savingsContribution.findUniqueOrThrow({ where: { id: contributionId } });

    const after = await deleteContribution(w.userId, g.id, contributionId);
    expect(after.status).toBe("ACTIVE");
    expect(after.collected).toBe(m(0));
    expect(after.contributions).toEqual([]);
    expect(await balance(w.userId, w.bank)).toBe(m(10000000));
    expect(await balance(w.userId, w.savings)).toBe(m(0));
    const tx = await db.transaction.findUniqueOrThrow({ where: { id: row.transactionId! } });
    expect(tx.deletedAt).not.toBeNull();
    const audit = await db.auditLog.count({ where: { userId: w.userId, entityType: "transaction", entityId: row.transactionId!, action: "DELETE" } });
    expect(audit).toBe(1);
  });

  it("tanpa transfer: hanya baris kontribusi; menghapus setoran yang sudah 'dipakai' penarikan ditolak", async () => {
    const w = await world();
    const g = await newGoal(w);
    const a = await contribute(w, g.id, { direction: "DEPOSIT", amount: "300000", date: "2026-06-01" });
    const depositId = a.contributions[0]!.id;
    await contribute(w, g.id, { direction: "WITHDRAWAL", amount: "200000", date: "2026-06-02" });
    expect(await catchError(() => deleteContribution(w.userId, g.id, depositId))).toMatchObject({ code: "CONFLICT" });
    const wdId = (await getGoal(w.userId, g.id)).contributions.find((c) => c.amount.startsWith("-"))!.id;
    expect((await deleteContribution(w.userId, g.id, wdId)).collected).toBe(m(300000));
  });

  it("kontribusi/tujuan milik user lain tidak bisa disentuh", async () => {
    const a = await world("goal-iso-a");
    const b = await world("goal-iso-b");
    const g = await newGoal(a);
    const done = await contribute(a, g.id, { direction: "DEPOSIT", amount: "1000" });
    const cid = done.contributions[0]!.id;
    expect(await catchError(() => deleteContribution(b.userId, g.id, cid))).toMatchObject({ code: "NOT_FOUND" });
    expect(await catchError(() => getGoal(b.userId, g.id))).toMatchObject({ code: "NOT_FOUND" });
    expect(await catchError(() => addContribution(b.userId, g.id, contributionSchema.parse({ direction: "DEPOSIT", amount: "1" })))).toMatchObject({ code: "NOT_FOUND" });
    expect(await catchError(() => deleteGoal(b.userId, g.id))).toMatchObject({ code: "NOT_FOUND" });
    expect(await listGoals(b.userId)).toEqual([]);
  });

  it("hapus tujuan: kontribusi ikut hilang, transfer tetap ada dan kembali bisa diubah", async () => {
    const w = await world();
    const g = await newGoal(w);
    await contribute(w, g.id, { direction: "DEPOSIT", amount: "50000", withTransfer: true, counterAccountId: w.bank });
    const txId = (await db.savingsContribution.findFirstOrThrow({ where: { goalId: g.id } })).transactionId!;
    await deleteGoal(w.userId, g.id);
    expect(await db.savingsContribution.count({ where: { goalId: g.id } })).toBe(0);
    expect((await db.transaction.findUniqueOrThrow({ where: { id: txId } })).deletedAt).toBeNull();
    expect(await balance(w.userId, w.savings)).toBe(m(50000));
  });
});

describe("validasi tujuan", () => {
  it("akun tertaut harus mata uang dasar dan milik user", async () => {
    const w = await world();
    const usd = (await mkAccount(w.userId, "Dompet XTS", { currency: FX, opening: "1", openingDate: "2020-01-01" })).id;
    expect(await catchError(() => newGoal(w, { linkedAccountId: usd }))).toMatchObject({ code: "VALIDATION_ERROR" });
    const other = await world("goal-v-other");
    expect(await catchError(() => newGoal(w, { linkedAccountId: other.bank }))).toMatchObject({ code: "NOT_FOUND" });
  });

  it("progres: kebutuhan per bulan dan estimasi tampil di view", async () => {
    const w = await world();
    const g = await newGoal(w, { deadline: "2099-12-31" });
    expect(g.monthsLeft).toBeGreaterThan(0);
    expect(g.requiredPerMonth).not.toBeNull();
    expect(g.estimatedDate).toBeNull();
    expect(g.currency).toBe("IDR");
  });
});

describe("transfer goal dikunci di API transaksi", () => {
  let A: TestAccount;
  beforeAll(async () => {
    A = await createAccount("goal-lock");
    accountsToDelete.push(A.userId);
  });

  it("PUT dan DELETE /api/v1/transactions/[id] ditolak 409; transaksi tetap utuh", async () => {
    const bank = (await mkAccount(A.userId, "BCA", { opening: "1000000", openingDate: "2020-01-01" })).id;
    const savings = (await mkAccount(A.userId, "Tabungan", { type: "SAVINGS", opening: "0", openingDate: "2020-01-01" })).id;
    const g = await createGoal(A.userId, createGoalSchema.parse({ name: "Dana darurat", targetAmount: "500000", linkedAccountId: savings }));
    await addContribution(A.userId, g.id, contributionSchema.parse({ direction: "DEPOSIT", amount: "100000", date: "2026-06-01", withTransfer: true, counterAccountId: bank }));
    const txId = (await db.savingsContribution.findFirstOrThrow({ where: { goalId: g.id } })).transactionId!;

    const put = await call(txIdRoute.PUT, `/api/v1/transactions/${txId}`, {
      method: "PUT",
      cookie: A.cookie,
      id: txId,
      body: { type: "TRANSFER", fromAccountId: bank, toAccountId: savings, amount: "1", date: "2026-06-01" },
    });
    expect(put.status).toBe(409);
    const del = await call(txIdRoute.DELETE, `/api/v1/transactions/${txId}`, { method: "DELETE", cookie: A.cookie, id: txId });
    expect(del.status).toBe(409);
    const tx = await db.transaction.findUniqueOrThrow({ where: { id: txId } });
    expect(tx.deletedAt).toBeNull();
    expect(await balance(A.userId, savings)).toBe(m(100000));
  });
});

describe("API goals", () => {
  let A: TestAccount;
  let B: TestAccount;
  let readToken = "";
  beforeAll(async () => {
    A = await createAccount("goal-api-a");
    B = await createAccount("goal-api-b");
    accountsToDelete.push(A.userId, B.userId);
    readToken = (await createToken(A.cookie, { scopes: ["planning:read"] })).token;
    expect(readToken).not.toBe("");
  });

  it("alur lengkap dengan sesi: buat, setor, hapus kontribusi, ubah, hapus", async () => {
    const post = await call(goalsRoute.POST, "/api/v1/goals", { method: "POST", cookie: A.cookie, body: { name: "Laptop", targetAmount: "2000000" } });
    expect(post.status).toBe(201);
    const id = post.data.id as string;

    const dep = await call(contributionsRoute.POST, `/api/v1/goals/${id}/contributions`, {
      method: "POST",
      cookie: A.cookie,
      id,
      body: { direction: "DEPOSIT", amount: "750000", date: "2026-06-01" },
    });
    expect(dep.status).toBe(201);
    expect(dep.data.collected).toBe(m(750000));
    const cid = dep.data.contributions[0].id as string;

    const bad = await call(contributionsRoute.POST, `/api/v1/goals/${id}/contributions`, {
      method: "POST",
      cookie: A.cookie,
      id,
      body: { direction: "WITHDRAWAL", amount: "9999999" },
    });
    expect(bad.status).toBe(422);

    const patch = await call(goalIdRoute.PATCH, `/api/v1/goals/${id}`, { method: "PATCH", cookie: A.cookie, id, body: { name: "Laptop baru" } });
    expect(patch.data.name).toBe("Laptop baru");
    expect((await call(goalIdRoute.PATCH, `/api/v1/goals/${id}`, { method: "PATCH", cookie: A.cookie, id, body: { status: "ACHIEVED" } })).status).toBe(422);

    // user lain tidak bisa menyentuh
    expect((await call(goalIdRoute.GET, `/api/v1/goals/${id}`, { cookie: B.cookie, id })).status).toBe(404);
    const path = `/api/v1/goals/${id}/contributions/${cid}`;
    const params = { params: Promise.resolve({ id, contributionId: cid }) };
    expect((await contributionIdRoute.DELETE(req(path, { method: "DELETE", cookie: B.cookie }), params)).status).toBe(404);

    const delC = await contributionIdRoute.DELETE(req(path, { method: "DELETE", cookie: A.cookie }), params);
    expect(delC.status).toBe(200);
    expect(((await delC.json()) as { data: { collected: string } }).data.collected).toBe(m(0));
  });

  it("token planning:read: GET 200, mutasi ditolak", async () => {
    const list = await call(goalsRoute.GET, "/api/v1/goals", { bearer: readToken });
    expect(list.status).toBe(200);
    expect(Array.isArray(list.data.items)).toBe(true);
    expect((await call(goalsRoute.POST, "/api/v1/goals", { method: "POST", bearer: readToken, body: { name: "X", targetAmount: "1" } })).status).toBe(401);
    expect((await call(goalsRoute.GET, "/api/v1/goals")).status).toBe(401);
    expect((await call(goalsRoute.GET, "/api/v1/goals", { cookie: B.cookie })).data.items).toEqual([]);
  });
});

