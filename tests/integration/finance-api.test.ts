import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as accountArchive from "@/app/api/v1/accounts/[id]/archive/route";
import * as accountItem from "@/app/api/v1/accounts/[id]/route";
import * as accountsRoute from "@/app/api/v1/accounts/route";
import * as attachmentItem from "@/app/api/v1/attachments/[id]/route";
import * as balanceChecksRoute from "@/app/api/v1/balance-checks/route";
import * as categoryArchive from "@/app/api/v1/categories/[id]/archive/route";
import * as categoryItem from "@/app/api/v1/categories/[id]/route";
import * as categoriesRoute from "@/app/api/v1/categories/route";
import * as quickBalanceRoute from "@/app/api/v1/quick/balance-check/route";
import * as quickOptionsRoute from "@/app/api/v1/quick/options/route";
import * as quickTxRoute from "@/app/api/v1/quick/transactions/route";
import * as txAttachments from "@/app/api/v1/transactions/[id]/attachments/route";
import * as txRestore from "@/app/api/v1/transactions/[id]/restore/route";
import * as txItem from "@/app/api/v1/transactions/[id]/route";
import * as txRoute from "@/app/api/v1/transactions/route";
import { createAccount, createToken, db, deleteAccount, type TestAccount } from "../support/auth-helpers";
import { JPEG, call, callUpload } from "../support/finance";

const created: string[] = [];
const A = {} as TestAccount & {
  account: string;
  wallet: string;
  category: string;
  food: string;
  salary: string;
  tx: string;
  transferTx: string;
  feeTx: string;
  deletedTx: string;
  attachment: string;
  check: string;
  token: string;
};
const B = {} as TestAccount & { account: string; food: string; salary: string; token: string };

async function categoryIdOf(cookie: string, name: string) {
  const r = await call(categoriesRoute.GET, "/api/v1/categories?includeArchived=true", { cookie });
  const flat = (r.data as { id: string; name: string; children: { id: string; name: string }[] }[]).flatMap((n) => [n, ...n.children]);
  return flat.find((c) => c.name === name)!.id as string;
}

async function seedUser(acc: TestAccount, label: string) {
  const bank = await call(accountsRoute.POST, "/api/v1/accounts", {
    cookie: acc.cookie,
    method: "POST",
    body: { name: `${label}-BCA`, type: "BANK", openingBalance: "1000000", openingDate: "2026-01-01" },
  });
  expect(bank.status, JSON.stringify(bank.json)).toBe(201);
  const food = await categoryIdOf(acc.cookie, "Makan di Luar");
  const salary = await categoryIdOf(acc.cookie, "Gaji");
  return { account: bank.data.id as string, food, salary };
}

beforeAll(async () => {
  const a = await createAccount("fina");
  const b = await createAccount("finb");
  created.push(a.userId, b.userId);
  Object.assign(A, a);
  Object.assign(B, b);
  Object.assign(A, await seedUser(a, "A"));
  Object.assign(B, await seedUser(b, "B"));

  const wallet = await call(accountsRoute.POST, "/api/v1/accounts", {
    cookie: A.cookie,
    method: "POST",
    body: { name: "A-GoPay", type: "EWALLET" },
  });
  A.wallet = wallet.data.id;
  const cat = await call(categoriesRoute.POST, "/api/v1/categories", {
    cookie: A.cookie,
    method: "POST",
    body: { name: "Kategori Rahasia A", kind: "EXPENSE" },
  });
  expect(cat.status).toBe(201);
  A.category = cat.data.id;

  const tx = await call(txRoute.POST, "/api/v1/transactions", {
    cookie: A.cookie,
    method: "POST",
    body: { type: "EXPENSE", accountId: A.account, categoryId: A.category, amount: "50000", date: "2026-02-01", description: "Rahasia A" },
  });
  expect(tx.status).toBe(201);
  A.tx = tx.data.transaction.id;

  const tr = await call(txRoute.POST, "/api/v1/transactions", {
    cookie: A.cookie,
    method: "POST",
    body: { type: "TRANSFER", fromAccountId: A.account, toAccountId: A.wallet, amount: "10000", fee: "2500", date: "2026-02-02" },
  });
  expect(tr.status).toBe(201);
  A.transferTx = tr.data.transaction.id;
  A.feeTx = tr.data.transaction.children[0].id;

  const del = await call(txRoute.POST, "/api/v1/transactions", {
    cookie: A.cookie,
    method: "POST",
    body: { type: "INCOME", accountId: A.account, categoryId: A.salary, amount: "777", date: "2026-02-03" },
  });
  A.deletedTx = del.data.transaction.id;
  expect((await call(txItem.DELETE, "", { cookie: A.cookie, method: "DELETE", id: A.deletedTx })).status).toBe(204);

  const up = await callUpload(txAttachments.POST, `/api/v1/transactions/${A.tx}/attachments`, { cookie: A.cookie, id: A.tx }, { name: "struk.jpg", bytes: JPEG() });
  expect(up.status, JSON.stringify(up.json)).toBe(201);
  A.attachment = up.data.id;

  const chk = await call(balanceChecksRoute.POST, "/api/v1/balance-checks", {
    cookie: A.cookie,
    method: "POST",
    body: { accountId: A.account, checkedDate: "2026-02-10", actualBalance: "1" },
  });
  expect(chk.status).toBe(201);
  A.check = chk.data.id;

  A.token = (await createToken(A.cookie, { name: "A-all", scopes: ["transactions:write", "transactions:read", "accounts:read", "reconciliation:write"] })).token;
  B.token = (await createToken(B.cookie, { name: "B-all", scopes: ["transactions:write", "transactions:read", "accounts:read", "reconciliation:write"] })).token;
});

afterAll(async () => {
  for (const id of created) await deleteAccount(id);
  await db.$disconnect();
});

async function snapshotA() {
  const [tx, entries, accounts, categories, attachments, checks, deleted] = await Promise.all([
    db.transaction.count({ where: { userId: A.userId } }),
    db.transactionEntry.count({ where: { userId: A.userId } }),
    db.account.findMany({ where: { userId: A.userId }, orderBy: { id: "asc" } }),
    db.category.findMany({ where: { userId: A.userId }, orderBy: { id: "asc" } }),
    db.transactionAttachment.count({ where: { userId: A.userId } }),
    db.balanceCheck.findMany({ where: { userId: A.userId }, orderBy: { id: "asc" } }),
    db.transaction.count({ where: { userId: A.userId, deletedAt: { not: null } } }),
  ]);
  return JSON.stringify({ tx, entries, accounts, categories, attachments, checks, deleted });
}

// ---------------------------------------------------------------------------
describe("isolasi antar user lewat HTTP (B menyerang data A)", () => {
  const cookieB = () => ({ cookie: B.cookie });
  const bodies = {
    expense: (extra: object) => ({ type: "EXPENSE", accountId: B.account, categoryId: B.food, amount: "1000", date: "2026-02-01", ...extra }),
  };

  it("akun A: GET/PATCH/DELETE/archive/unarchive → 404 dan data A tidak berubah", async () => {
    const before = await snapshotA();
    const id = A.account;
    expect((await call(accountItem.GET, "", { ...cookieB(), id })).status).toBe(404);
    expect((await call(accountItem.PATCH, "", { ...cookieB(), method: "PATCH", id, body: { name: "Dibajak" } })).status).toBe(404);
    expect((await call(accountItem.DELETE, "", { ...cookieB(), method: "DELETE", id })).status).toBe(404);
    expect((await call(accountArchive.POST, "", { ...cookieB(), method: "POST", id })).status).toBe(404);
    expect((await call(accountArchive.DELETE, "", { ...cookieB(), method: "DELETE", id })).status).toBe(404);
    expect(await snapshotA()).toBe(before);
  });

  it("daftar akun B tidak memuat akun A", async () => {
    const r = await call(accountsRoute.GET, "/api/v1/accounts?includeArchived=true", cookieB());
    expect(r.status).toBe(200);
    const ids = (r.data.accounts as { id: string }[]).map((a) => a.id);
    expect(ids).toContain(B.account);
    expect(ids).not.toContain(A.account);
    expect(JSON.stringify(r.json)).not.toContain("A-BCA");
  });

  it("kategori A: PATCH/DELETE/archive/unarchive → 404; daftar B tidak memuatnya; induk A di payload B → 404", async () => {
    const before = await snapshotA();
    const id = A.category;
    expect((await call(categoryItem.PATCH, "", { ...cookieB(), method: "PATCH", id, body: { name: "x" } })).status).toBe(404);
    expect((await call(categoryItem.DELETE, "", { ...cookieB(), method: "DELETE", id })).status).toBe(404);
    expect((await call(categoryArchive.POST, "", { ...cookieB(), method: "POST", id })).status).toBe(404);
    expect((await call(categoryArchive.DELETE, "", { ...cookieB(), method: "DELETE", id })).status).toBe(404);
    const create = await call(categoriesRoute.POST, "/api/v1/categories", {
      ...cookieB(),
      method: "POST",
      body: { name: "Anak", kind: "EXPENSE", parentId: A.category },
    });
    expect(create.status).toBe(404);
    const list = await call(categoriesRoute.GET, "/api/v1/categories?includeArchived=true", cookieB());
    expect(JSON.stringify(list.json)).not.toContain("Kategori Rahasia A");
    expect(await snapshotA()).toBe(before);
    expect(await db.category.count({ where: { userId: B.userId, name: "Anak" } })).toBe(0);
  });

  it("transaksi A: GET/PUT/DELETE/restore → 404 dan data A tidak berubah", async () => {
    const before = await snapshotA();
    const put = { type: "EXPENSE", accountId: B.account, categoryId: B.food, amount: "1", date: "2026-02-01" };
    for (const id of [A.tx, A.transferTx, A.feeTx]) {
      expect((await call(txItem.GET, "", { ...cookieB(), id })).status).toBe(404);
      expect((await call(txItem.PUT, "", { ...cookieB(), method: "PUT", id, body: put })).status).toBe(404);
      expect((await call(txItem.DELETE, "", { ...cookieB(), method: "DELETE", id })).status).toBe(404);
    }
    expect((await call(txRestore.POST, "", { ...cookieB(), method: "POST", id: A.deletedTx })).status).toBe(404);
    expect(await snapshotA()).toBe(before);
    // transaksi A yang terhapus tetap terhapus
    expect((await db.transaction.findUniqueOrThrow({ where: { id: A.deletedTx } })).deletedAt).not.toBeNull();
  });

  it("daftar transaksi B tidak pernah memuat data A, termasuk filter akun/kategori milik A", async () => {
    for (const qs of ["", "?deleted=true", `?accountId=${A.account}`, `?categoryId=${A.category}`, "?q=Rahasia", "?pageSize=100"]) {
      const r = await call(txRoute.GET, `/api/v1/transactions${qs}`, cookieB());
      expect(r.status, qs).toBe(200);
      expect(JSON.stringify(r.json), qs).not.toContain(A.tx);
      expect(JSON.stringify(r.json), qs).not.toContain("Rahasia A");
      expect(JSON.stringify(r.json), qs).not.toContain(A.userId);
    }
    expect((await call(txRoute.GET, `/api/v1/transactions?accountId=${A.account}`, cookieB())).data.total).toBe(0);
    expect((await call(txRoute.GET, `/api/v1/transactions?categoryId=${A.category}`, cookieB())).data.total).toBe(0);
  });

  it("membuat transaksi B memakai accountId/categoryId A → 404 dan tidak ada yang dibuat", async () => {
    const before = await snapshotA();
    const countB = () => db.transaction.count({ where: { userId: B.userId } });
    const beforeB = await countB();
    const attempts = [
      bodies.expense({ accountId: A.account }),
      bodies.expense({ categoryId: A.category }),
      { type: "INCOME", accountId: A.account, categoryId: B.salary, amount: "1", date: "2026-02-01" },
      { type: "TRANSFER", fromAccountId: B.account, toAccountId: A.account, amount: "1", date: "2026-02-01" },
      { type: "TRANSFER", fromAccountId: A.account, toAccountId: B.account, amount: "1", date: "2026-02-01" },
      { type: "TRANSFER", fromAccountId: B.account, toAccountId: B.account, amount: "1", date: "2026-02-01" },
      { type: "TRANSFER", fromAccountId: B.account, toAccountId: A.wallet, amount: "1", fee: "1", date: "2026-02-01" },
      { type: "TRANSFER", fromAccountId: B.account, toAccountId: A.wallet, amount: "1", date: "2026-02-01", feeCategoryId: A.category, fee: "1" },
      { type: "ADJUSTMENT", accountId: A.account, amount: "-999", date: "2026-02-01" },
    ];
    for (const body of attempts) {
      const r = await call(txRoute.POST, "/api/v1/transactions", { ...cookieB(), method: "POST", body });
      expect([404, 422], JSON.stringify(body) + JSON.stringify(r.json)).toContain(r.status);
    }
    expect(await countB()).toBe(beforeB);
    expect(await snapshotA()).toBe(before);
  });

  it("mengedit transaksi B dengan akun/kategori A → 404 dan transaksi B tidak berubah", async () => {
    const own = await call(txRoute.POST, "/api/v1/transactions", { ...cookieB(), method: "POST", body: bodies.expense({}) });
    const id = own.data.transaction.id as string;
    const r = await call(txItem.PUT, "", { ...cookieB(), method: "PUT", id, body: bodies.expense({ accountId: A.account, amount: "9" }) });
    expect(r.status).toBe(404);
    const r2 = await call(txItem.PUT, "", { ...cookieB(), method: "PUT", id, body: bodies.expense({ categoryId: A.category, amount: "9" }) });
    expect(r2.status).toBe(404);
    const now = await call(txItem.GET, "", { ...cookieB(), id });
    expect(now.data.amount).toBe("1000.0000");
    expect(now.data.entries[0].accountId).toBe(B.account);
  });

  it("lampiran A: list/unggah/unduh/hapus oleh B → 404; file tidak tersimpan", async () => {
    const before = await snapshotA();
    expect((await call(txAttachments.GET, "", { ...cookieB(), id: A.tx })).status).toBe(404);
    const up = await callUpload(txAttachments.POST, `/api/v1/transactions/${A.tx}/attachments`, { ...cookieB(), id: A.tx }, { name: "x.jpg", bytes: JPEG() });
    expect(up.status).toBe(404);
    expect((await call(attachmentItem.GET, "", { ...cookieB(), id: A.attachment })).status).toBe(404);
    expect((await call(attachmentItem.DELETE, "", { ...cookieB(), method: "DELETE", id: A.attachment })).status).toBe(404);
    expect(await snapshotA()).toBe(before);
    // A masih bisa mengunduh
    expect((await call(attachmentItem.GET, "", { cookie: A.cookie, id: A.attachment })).status).toBe(200);
  });

  it("cek saldo A: B tidak bisa membuat untuk akun A, daftar B kosong dari data A", async () => {
    const before = await snapshotA();
    const r = await call(balanceChecksRoute.POST, "/api/v1/balance-checks", {
      ...cookieB(),
      method: "POST",
      body: { accountId: A.account, checkedDate: "2026-02-10", actualBalance: "0", adjust: true },
    });
    expect(r.status).toBe(404);
    const list = await call(balanceChecksRoute.GET, `/api/v1/balance-checks?accountId=${A.account}`, cookieB());
    expect(list.status).toBe(200);
    expect(list.data).toEqual([]);
    expect(JSON.stringify((await call(balanceChecksRoute.GET, "/api/v1/balance-checks", cookieB())).json)).not.toContain(A.check);
    expect(await snapshotA()).toBe(before);
  });

  it("quick capture B tidak bisa menyebut akun A (nama maupun UUID)", async () => {
    const before = await snapshotA();
    for (const account of ["A-BCA", A.account.toUpperCase(), A.account]) {
      const r = await call(quickTxRoute.POST, "/api/v1/quick/transactions", { bearer: B.token, method: "POST", body: { amount: "1000", account } });
      expect(r.status, account).toBe(422);
      // pesan boleh menggemakan input sendiri, tetapi daftar "available" hanya berisi akun B
      expect(r.error.details.available).toEqual(["B-BCA"]);
    }
    const bal = await call(quickBalanceRoute.POST, "/api/v1/quick/balance-check", {
      bearer: B.token,
      method: "POST",
      body: { account: "A-BCA", balance: "1" },
    });
    expect(bal.status).toBe(422);
    const opts = await call(quickOptionsRoute.GET, "/api/v1/quick/options", { bearer: B.token });
    expect(opts.status).toBe(200);
    expect(opts.data.accounts).toEqual(["B-BCA"]);
    expect(JSON.stringify(opts.json)).not.toContain("Kategori Rahasia A");
    expect(await snapshotA()).toBe(before);
  });

  it("token B tidak bisa membaca data A", async () => {
    expect((await call(txItem.GET, "", { bearer: B.token, id: A.tx })).status).toBe(404);
    expect((await call(accountItem.GET, "", { bearer: B.token, id: A.account })).status).toBe(404);
    const list = await call(txRoute.GET, "/api/v1/transactions", { bearer: B.token });
    expect(JSON.stringify(list.json)).not.toContain(A.tx);
  });
});

// ---------------------------------------------------------------------------
describe("autentikasi & scope token", () => {
  const endpoints: { name: string; handler: unknown; method: string; path: string; id?: string }[] = [
    { name: "GET accounts", handler: accountsRoute.GET, method: "GET", path: "/api/v1/accounts" },
    { name: "POST accounts", handler: accountsRoute.POST, method: "POST", path: "/api/v1/accounts" },
    { name: "GET account", handler: accountItem.GET, method: "GET", path: "/x", id: "a" },
    { name: "PATCH account", handler: accountItem.PATCH, method: "PATCH", path: "/x", id: "a" },
    { name: "DELETE account", handler: accountItem.DELETE, method: "DELETE", path: "/x", id: "a" },
    { name: "POST archive", handler: accountArchive.POST, method: "POST", path: "/x", id: "a" },
    { name: "GET categories", handler: categoriesRoute.GET, method: "GET", path: "/api/v1/categories" },
    { name: "POST categories", handler: categoriesRoute.POST, method: "POST", path: "/api/v1/categories" },
    { name: "PATCH category", handler: categoryItem.PATCH, method: "PATCH", path: "/x", id: "a" },
    { name: "DELETE category", handler: categoryItem.DELETE, method: "DELETE", path: "/x", id: "a" },
    { name: "POST category archive", handler: categoryArchive.POST, method: "POST", path: "/x", id: "a" },
    { name: "GET transactions", handler: txRoute.GET, method: "GET", path: "/api/v1/transactions" },
    { name: "POST transactions", handler: txRoute.POST, method: "POST", path: "/api/v1/transactions" },
    { name: "GET transaction", handler: txItem.GET, method: "GET", path: "/x", id: "a" },
    { name: "PUT transaction", handler: txItem.PUT, method: "PUT", path: "/x", id: "a" },
    { name: "DELETE transaction", handler: txItem.DELETE, method: "DELETE", path: "/x", id: "a" },
    { name: "POST restore", handler: txRestore.POST, method: "POST", path: "/x", id: "a" },
    { name: "GET tx attachments", handler: txAttachments.GET, method: "GET", path: "/x", id: "a" },
    { name: "POST tx attachments", handler: txAttachments.POST, method: "POST", path: "/x", id: "a" },
    { name: "GET attachment", handler: attachmentItem.GET, method: "GET", path: "/x", id: "a" },
    { name: "DELETE attachment", handler: attachmentItem.DELETE, method: "DELETE", path: "/x", id: "a" },
    { name: "GET balance-checks", handler: balanceChecksRoute.GET, method: "GET", path: "/api/v1/balance-checks" },
    { name: "POST balance-checks", handler: balanceChecksRoute.POST, method: "POST", path: "/api/v1/balance-checks" },
    { name: "POST quick tx", handler: quickTxRoute.POST, method: "POST", path: "/api/v1/quick/transactions" },
    { name: "GET quick options", handler: quickOptionsRoute.GET, method: "GET", path: "/api/v1/quick/options" },
    { name: "POST quick balance", handler: quickBalanceRoute.POST, method: "POST", path: "/api/v1/quick/balance-check" },
  ];

  it("tanpa kredensial semua endpoint menjawab 401", async () => {
    const before = await snapshotA();
    for (const e of endpoints) {
      const r = await call(e.handler, e.path, { method: e.method, id: e.id, origin: null });
      expect(r.status, e.name).toBe(401);
      expect(r.error.code, e.name).toBe("UNAUTHORIZED");
    }
    expect(await snapshotA()).toBe(before);
  });

  it("token tidak valid ditolak 401 di endpoint yang menerima token", async () => {
    const r = await call(txRoute.GET, "/api/v1/transactions", { bearer: "fin_tidak-valid-sama-sekali" });
    expect(r.status).toBe(401);
  });

  it("token hanya transactions:write: boleh quick capture, quick options, POST transaksi, unggah lampiran; tidak boleh membaca", async () => {
    const { token } = await createToken(A.cookie, { name: "w-only", scopes: ["transactions:write"] });
    const q = await call(quickTxRoute.POST, "/api/v1/quick/transactions", {
      bearer: token,
      method: "POST",
      body: { amount: "35.000", account: "A-BCA", category: "Makan di Luar", idempotencyKey: "scope-test-0001" },
    });
    expect(q.status, JSON.stringify(q.json)).toBe(201);
    expect(q.data.transaction.source).toBe("SHORTCUT");
    expect(q.data.message).toMatch(/^Tercatat:/);

    const again = await call(quickTxRoute.POST, "/api/v1/quick/transactions", {
      bearer: token,
      method: "POST",
      body: { amount: "35.000", account: "A-BCA", category: "Makan di Luar", idempotencyKey: "scope-test-0001" },
    });
    expect(again.status).toBe(200);
    expect(again.data.replayed).toBe(true);
    expect(again.data.transaction.id).toBe(q.data.transaction.id);

    expect((await call(quickOptionsRoute.GET, "/api/v1/quick/options", { bearer: token })).status).toBe(200);

    const full = await call(txRoute.POST, "/api/v1/transactions", {
      bearer: token,
      method: "POST",
      body: { type: "EXPENSE", accountId: A.account, categoryId: A.food, amount: "1000", date: "2026-02-05" },
    });
    expect(full.status).toBe(201);
    expect(full.data.transaction.source).toBe("SHORTCUT");

    const upload = await callUpload(txAttachments.POST, "", { bearer: token, id: full.data.transaction.id }, { name: "s.jpg", bytes: JPEG() });
    expect(upload.status).toBe(201);

    // tidak boleh membaca / rekonsiliasi
    const denied = [
      await call(txRoute.GET, "/api/v1/transactions", { bearer: token }),
      await call(txItem.GET, "", { bearer: token, id: A.tx }),
      await call(accountsRoute.GET, "/api/v1/accounts", { bearer: token }),
      await call(accountItem.GET, "", { bearer: token, id: A.account }),
      await call(categoriesRoute.GET, "/api/v1/categories", { bearer: token }),
      await call(balanceChecksRoute.GET, "/api/v1/balance-checks", { bearer: token }),
      await call(balanceChecksRoute.POST, "/api/v1/balance-checks", { bearer: token, method: "POST", body: { accountId: A.account, actualBalance: "1" } }),
      await call(quickBalanceRoute.POST, "/api/v1/quick/balance-check", { bearer: token, method: "POST", body: { account: "A-BCA", balance: "1" } }),
    ];
    for (const r of denied) {
      expect(r.status).toBe(403);
      expect(r.error.code).toBe("FORBIDDEN");
    }
    expect(denied[0]!.error.details.requiredScopes).toEqual(["transactions:read"]);
  });

  it("token accounts:read: hanya GET akun & cek saldo", async () => {
    const { token } = await createToken(A.cookie, { name: "acc-read", scopes: ["accounts:read"] });
    const list = await call(accountsRoute.GET, "/api/v1/accounts", { bearer: token });
    expect(list.status).toBe(200);
    expect(list.data.accounts.length).toBeGreaterThan(0);
    expect(list.data.summary).toHaveProperty("netWorth");
    expect((await call(accountItem.GET, "", { bearer: token, id: A.account })).status).toBe(200);
    expect((await call(balanceChecksRoute.GET, "/api/v1/balance-checks", { bearer: token })).status).toBe(200);
    expect((await call(txRoute.GET, "/api/v1/transactions", { bearer: token })).status).toBe(403);
    expect(
      (await call(txRoute.POST, "/api/v1/transactions", { bearer: token, method: "POST", body: { type: "EXPENSE", accountId: A.account, categoryId: A.food, amount: "1", date: "2026-02-01" } })).status,
    ).toBe(403);
  });

  it("token transactions:read: baca transaksi & kategori, tapi tidak bisa menulis atau memakai endpoint khusus sesi", async () => {
    const { token } = await createToken(A.cookie, { name: "tx-read", scopes: ["transactions:read"] });
    expect((await call(txRoute.GET, "/api/v1/transactions", { bearer: token })).status).toBe(200);
    expect((await call(txItem.GET, "", { bearer: token, id: A.tx })).status).toBe(200);
    expect((await call(categoriesRoute.GET, "/api/v1/categories", { bearer: token })).status).toBe(200);
    expect(
      (await call(txRoute.POST, "/api/v1/transactions", { bearer: token, method: "POST", body: { type: "EXPENSE", accountId: A.account, categoryId: A.food, amount: "1", date: "2026-02-01" } })).status,
    ).toBe(403);
  });

  it("token reconciliation:write: boleh cek saldo; tidak boleh membaca daftar", async () => {
    const { token } = await createToken(A.cookie, { name: "rec", scopes: ["reconciliation:write"] });
    const r = await call(balanceChecksRoute.POST, "/api/v1/balance-checks", {
      bearer: token,
      method: "POST",
      body: { accountId: A.wallet, checkedDate: "2026-02-10", actualBalance: "10000" },
    });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    expect(r.data.status).toBe("MATCHED");
    const q = await call(quickBalanceRoute.POST, "/api/v1/quick/balance-check", { bearer: token, method: "POST", body: { account: "A-GoPay", balance: "10.000" } });
    expect(q.status).toBe(201);
    expect(q.data.message).toMatch(/cocok/);
    expect((await call(balanceChecksRoute.GET, "/api/v1/balance-checks", { bearer: token })).status).toBe(403);
  });

  it("endpoint khusus sesi menolak token semua-scope (401) dan tidak mengubah data", async () => {
    const before = await snapshotA();
    const token = A.token;
    const sessionOnly = [
      call(accountsRoute.POST, "/api/v1/accounts", { bearer: token, method: "POST", body: { name: "Via Token", type: "BANK" } }),
      call(accountItem.PATCH, "", { bearer: token, method: "PATCH", id: A.account, body: { name: "Via Token" } }),
      call(accountItem.DELETE, "", { bearer: token, method: "DELETE", id: A.wallet }),
      call(accountArchive.POST, "", { bearer: token, method: "POST", id: A.account }),
      call(categoriesRoute.POST, "/api/v1/categories", { bearer: token, method: "POST", body: { name: "Via Token", kind: "EXPENSE" } }),
      call(categoryItem.PATCH, "", { bearer: token, method: "PATCH", id: A.category, body: { name: "Via Token" } }),
      call(categoryItem.DELETE, "", { bearer: token, method: "DELETE", id: A.category }),
      call(categoryArchive.POST, "", { bearer: token, method: "POST", id: A.category }),
      call(txItem.PUT, "", { bearer: token, method: "PUT", id: A.tx, body: { type: "EXPENSE", accountId: A.account, categoryId: A.food, amount: "1", date: "2026-02-01" } }),
      call(txItem.DELETE, "", { bearer: token, method: "DELETE", id: A.tx }),
      call(txRestore.POST, "", { bearer: token, method: "POST", id: A.deletedTx }),
      call(txAttachments.GET, "", { bearer: token, id: A.tx }),
      call(attachmentItem.GET, "", { bearer: token, id: A.attachment }),
      call(attachmentItem.DELETE, "", { bearer: token, method: "DELETE", id: A.attachment }),
    ];
    for (const r of await Promise.all(sessionOnly)) {
      expect(r.status).toBe(401);
    }
    expect(await snapshotA()).toBe(before);
  });
});

// ---------------------------------------------------------------------------
describe("CSRF pada mutasi berbasis sesi", () => {
  const body = () => ({ type: "EXPENSE", accountId: A.account, categoryId: A.food, amount: "1", date: "2026-02-01" });
  const count = () => db.transaction.count({ where: { userId: A.userId } });

  it("origin asing, tanpa origin, atau sec-fetch-site cross-site/same-site ditolak 403 tanpa efek", async () => {
    const before = await count();
    const bad = [
      { origin: "http://evil.example" },
      { origin: null },
      { origin: null, headers: { "sec-fetch-site": "cross-site" } },
      { origin: null, headers: { "sec-fetch-site": "same-site" } },
      { headers: { "sec-fetch-site": "cross-site" } },
    ];
    for (const extra of bad) {
      const r = await call(txRoute.POST, "/api/v1/transactions", { cookie: A.cookie, method: "POST", body: body(), ...extra });
      expect(r.status, JSON.stringify(extra)).toBe(403);
    }
    const del = await call(txItem.DELETE, "", { cookie: A.cookie, method: "DELETE", id: A.tx, origin: "http://evil.example" });
    expect(del.status).toBe(403);
    const patch = await call(accountItem.PATCH, "", { cookie: A.cookie, method: "PATCH", id: A.account, body: { name: "x" }, origin: "http://evil.example" });
    expect(patch.status).toBe(403);
    expect(await count()).toBe(before);
    expect((await call(txItem.GET, "", { cookie: A.cookie, id: A.tx })).status).toBe(200);
  });

  it("sec-fetch-site: same-origin tanpa Origin diterima; GET tidak butuh origin", async () => {
    const r = await call(txRoute.POST, "/api/v1/transactions", {
      cookie: A.cookie,
      method: "POST",
      body: { ...body(), idempotencyKey: "csrf-ok-0001" },
      origin: null,
      headers: { "sec-fetch-site": "same-origin" },
    });
    expect(r.status).toBe(201);
    expect((await call(txRoute.GET, "/api/v1/transactions", { cookie: A.cookie, origin: null })).status).toBe(200);
  });

  it("token API tidak terkena pemeriksaan origin (klien non-browser seperti Shortcut)", async () => {
    const r = await call(quickTxRoute.POST, "/api/v1/quick/transactions", {
      bearer: A.token,
      method: "POST",
      origin: null,
      body: { amount: "1000", account: "A-BCA", idempotencyKey: "csrf-token-0001" },
    });
    expect(r.status).toBe(201);
  });

  it("upload lampiran lewat sesi dengan origin asing ditolak 403", async () => {
    const request = new NextRequest(`http://localhost:3000/api/v1/transactions/${A.tx}/attachments`, {
      method: "POST",
      headers: { cookie: A.cookie, origin: "http://evil.example" },
      body: (() => {
        const f = new FormData();
        f.append("file", new File([JPEG() as BlobPart], "x.jpg"));
        return f;
      })(),
    });
    const res = await txAttachments.POST(request, { params: Promise.resolve({ id: A.tx }) });
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
describe("alur CRUD lewat HTTP", () => {
  it("akun: buat → daftar+ringkasan → ubah → arsip → aktifkan → hapus", async () => {
    const c = { cookie: A.cookie };
    const made = await call(accountsRoute.POST, "/api/v1/accounts", {
      ...c,
      method: "POST",
      body: { name: "Kartu Kredit X", type: "CREDIT_CARD", openingBalance: "-250000.50", openingDate: "2026-01-01" },
    });
    expect(made.status).toBe(201);
    expect(made.data).toMatchObject({ balance: "-250000.5000", isLiability: true, isLiquid: false, currency: "IDR" });
    const id = made.data.id as string;

    const list = await call(accountsRoute.GET, "/api/v1/accounts", c);
    expect(list.data.summary.totalLiabilities).toMatch(/^\d+\.\d{4}$/);

    const patched = await call(accountItem.PATCH, "", { ...c, method: "PATCH", id, body: { name: "Kartu X2", institution: "  Bank Z " } });
    expect(patched.data).toMatchObject({ name: "Kartu X2", institution: "Bank Z" });

    const arch = await call(accountArchive.POST, "", { ...c, method: "POST", id });
    expect(arch.status).toBe(200);
    expect(arch.data.archivedAt).not.toBeNull();
    const hidden = await call(accountsRoute.GET, "/api/v1/accounts", c);
    expect((hidden.data.accounts as { id: string }[]).map((a) => a.id)).not.toContain(id);
    const shown = await call(accountsRoute.GET, "/api/v1/accounts?includeArchived=true", c);
    expect((shown.data.accounts as { id: string }[]).map((a) => a.id)).toContain(id);
    expect((await call(accountArchive.DELETE, "", { ...c, method: "DELETE", id })).data.archivedAt).toBeNull();

    const del = await call(accountItem.DELETE, "", { ...c, method: "DELETE", id });
    expect(del.status).toBe(204);
    expect((await call(accountItem.GET, "", { ...c, id })).status).toBe(404);
  });

  it("akun dengan riwayat: DELETE → 409; nama duplikat → 409", async () => {
    const r = await call(accountItem.DELETE, "", { cookie: A.cookie, method: "DELETE", id: A.account });
    expect(r.status).toBe(409);
    const dup = await call(accountsRoute.POST, "/api/v1/accounts", { cookie: A.cookie, method: "POST", body: { name: "A-BCA", type: "BANK" } });
    expect(dup.status).toBe(409);
  });

  it("kategori: buat induk+sub, sub level 2 ditolak, arsip, hapus", async () => {
    const c = { cookie: A.cookie };
    const parent = await call(categoriesRoute.POST, "/api/v1/categories", { ...c, method: "POST", body: { name: "Induk Uji", kind: "INCOME" } });
    expect(parent.status).toBe(201);
    const sub = await call(categoriesRoute.POST, "/api/v1/categories", {
      ...c,
      method: "POST",
      body: { name: "Sub Uji", kind: "EXPENSE", parentId: parent.data.id },
    });
    expect(sub.status).toBe(201);
    expect(sub.data.kind).toBe("INCOME");
    const deep = await call(categoriesRoute.POST, "/api/v1/categories", { ...c, method: "POST", body: { name: "Deep", kind: "INCOME", parentId: sub.data.id } });
    expect(deep.status).toBe(422);
    expect((await call(categoryItem.PATCH, "", { ...c, method: "PATCH", id: sub.data.id, body: { name: "Sub Baru" } })).data.name).toBe("Sub Baru");
    expect((await call(categoryItem.DELETE, "", { ...c, method: "DELETE", id: parent.data.id })).status).toBe(409);
    expect((await call(categoryArchive.POST, "", { ...c, method: "POST", id: parent.data.id })).status).toBe(204);
    const tree = await call(categoriesRoute.GET, "/api/v1/categories?kind=INCOME", c);
    expect(JSON.stringify(tree.json)).not.toContain("Induk Uji");
    expect((await call(categoryArchive.DELETE, "", { ...c, method: "DELETE", id: parent.data.id })).status).toBe(204);
    expect((await call(categoryItem.DELETE, "", { ...c, method: "DELETE", id: sub.data.id })).status).toBe(204);
    expect((await call(categoryItem.DELETE, "", { ...c, method: "DELETE", id: parent.data.id })).status).toBe(204);
  });

  it("kategori sistem: arsip & hapus → 422", async () => {
    const id = await categoryIdOf(A.cookie, "Biaya Admin & Bank");
    expect((await call(categoryArchive.POST, "", { cookie: A.cookie, method: "POST", id })).status).toBe(422);
    expect((await call(categoryItem.DELETE, "", { cookie: A.cookie, method: "DELETE", id })).status).toBe(422);
  });

  it("kategori yang sudah dipakai: DELETE → 409 (arsip tetap bisa)", async () => {
    expect((await call(categoryItem.DELETE, "", { cookie: A.cookie, method: "DELETE", id: A.category })).status).toBe(409);
  });

  it("transaksi: buat → ambil → ubah → hapus → pulihkan, dengan kode status yang tepat", async () => {
    const c = { cookie: A.cookie };
    const body = { type: "EXPENSE", accountId: A.account, categoryId: A.food, amount: "12500.50", date: "2026-03-01", idempotencyKey: "crud-flow-0001" };
    const made = await call(txRoute.POST, "/api/v1/transactions", { ...c, method: "POST", body });
    expect(made.status).toBe(201);
    expect(made.data.replayed).toBe(false);
    const id = made.data.transaction.id as string;
    const replay = await call(txRoute.POST, "/api/v1/transactions", { ...c, method: "POST", body });
    expect(replay.status).toBe(200);
    expect(replay.data).toMatchObject({ replayed: true });
    expect(replay.data.transaction.id).toBe(id);

    const got = await call(txItem.GET, "", { ...c, id });
    expect(got.data).toMatchObject({ id, amount: "12500.5000", date: "2026-03-01", type: "EXPENSE" });

    const upd = await call(txItem.PUT, "", { ...c, method: "PUT", id, body: { ...body, amount: "100", idempotencyKey: undefined } });
    expect(upd.status).toBe(200);
    expect(upd.data.amount).toBe("100.0000");

    expect((await call(txItem.DELETE, "", { ...c, method: "DELETE", id })).status).toBe(204);
    expect((await call(txItem.GET, "", { ...c, id })).status).toBe(404);
    expect((await call(txItem.DELETE, "", { ...c, method: "DELETE", id })).status).toBe(404);
    const restored = await call(txRestore.POST, "", { ...c, method: "POST", id });
    expect(restored.status).toBe(200);
    expect(restored.data.deletedAt).toBeNull();
    expect((await call(txRestore.POST, "", { ...c, method: "POST", id })).status).toBe(404);
  });

  it("edit biaya anak / ubah type lewat HTTP → 409 / 422", async () => {
    const c = { cookie: A.cookie };
    const feePut = await call(txItem.PUT, "", {
      ...c,
      method: "PUT",
      id: A.feeTx,
      body: { type: "EXPENSE", accountId: A.account, categoryId: A.food, amount: "1", date: "2026-02-02" },
    });
    expect(feePut.status).toBe(409);
    expect((await call(txItem.DELETE, "", { ...c, method: "DELETE", id: A.feeTx })).status).toBe(409);
    const typePut = await call(txItem.PUT, "", {
      ...c,
      method: "PUT",
      id: A.tx,
      body: { type: "INCOME", accountId: A.account, categoryId: A.salary, amount: "1", date: "2026-02-01" },
    });
    expect(typePut.status).toBe(422);
  });

  it("transfer lewat HTTP: kategori biaya & akun beda mata uang", async () => {
    const usd = await call(accountsRoute.POST, "/api/v1/accounts", { cookie: A.cookie, method: "POST", body: { name: "A-USD", type: "BANK", currency: "usd" } });
    expect(usd.status).toBe(201);
    const before = await db.transaction.count({ where: { userId: A.userId } });
    const r = await call(txRoute.POST, "/api/v1/transactions", {
      cookie: A.cookie,
      method: "POST",
      body: { type: "TRANSFER", fromAccountId: A.account, toAccountId: usd.data.id, amount: "100", fee: "10", date: "2026-02-01" },
    });
    expect(r.status).toBe(422);
    expect(await db.transaction.count({ where: { userId: A.userId } })).toBe(before);
  });

  it("cek saldo lewat HTTP: ADJUSTED lalu daftar", async () => {
    const acc = await call(accountsRoute.POST, "/api/v1/accounts", { cookie: A.cookie, method: "POST", body: { name: "A-Cek", type: "CASH", openingBalance: "100", openingDate: "2026-01-01" } });
    const r = await call(balanceChecksRoute.POST, "/api/v1/balance-checks", {
      cookie: A.cookie,
      method: "POST",
      body: { accountId: acc.data.id, checkedDate: "2026-01-31", actualBalance: "150", adjust: true },
    });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ status: "ADJUSTED", difference: "50.0000" });
    const list = await call(balanceChecksRoute.GET, `/api/v1/balance-checks?accountId=${acc.data.id}&limit=5`, { cookie: A.cookie });
    expect(list.data).toHaveLength(1);
    const future = await call(balanceChecksRoute.POST, "/api/v1/balance-checks", {
      cookie: A.cookie,
      method: "POST",
      body: { accountId: acc.data.id, checkedDate: "2999-01-01", actualBalance: "1" },
    });
    expect(future.status).toBe(422);
  });

  it("respons membawa x-request-id dan cache-control: no-store; error berbentuk { error: { code, message } }", async () => {
    const r = await call(txItem.GET, "", { cookie: A.cookie, id: "00000000-0000-4000-8000-000000000000" });
    expect(r.status).toBe(404);
    expect(r.res.headers.get("x-request-id")).toBeTruthy();
    expect(r.res.headers.get("cache-control")).toBe("no-store");
    expect(r.error).toMatchObject({ code: "NOT_FOUND" });
    expect(typeof r.error.message).toBe("string");
  });
});

// ---------------------------------------------------------------------------
describe("validasi input lewat HTTP", () => {
  const post = (body: unknown) => call(txRoute.POST, "/api/v1/transactions", { cookie: A.cookie, method: "POST", body });
  const base = () => ({ type: "EXPENSE", accountId: A.account, categoryId: A.food, amount: "1000", date: "2026-02-01" });
  const count = () => db.transaction.count({ where: { userId: A.userId } });

  it("nominal: eksponen, >4 desimal, pemisah ribuan, nol, negatif, number, >16 digit → 422 tanpa efek", async () => {
    const before = await count();
    for (const amount of ["1e3", "1E3", "1.00001", "1,000", "1.000,50", "0", "0.0000", "-5", "", " ", "abc", "12345678901234567", "Infinity", "NaN", 1000, null, "٣"]) {
      const r = await post({ ...base(), amount });
      expect(r.status, JSON.stringify(amount)).toBe(422);
      expect(r.error.code).toBe("VALIDATION_ERROR");
    }
    expect(await count()).toBe(before);
  });

  it("nominal valid: bilangan bulat, 1-4 desimal, tanda + dan spasi tepi", async () => {
    for (const amount of ["1", "12500", "12500.5", "0.0001", "9999999999999999", " 77 ", "+5"]) {
      const r = await post({ ...base(), amount, idempotencyKey: undefined });
      expect(r.status, amount).toBe(201);
    }
  });

  it("penyesuaian: nominal 0 ditolak, negatif diterima", async () => {
    const adj = (amount: string) => ({ type: "ADJUSTMENT", accountId: A.account, amount, date: "2026-02-01" });
    expect((await post(adj("0"))).status).toBe(422);
    expect((await post(adj("-0.0000"))).status).toBe(422);
    expect((await post(adj("-5"))).status).toBe(201);
  });

  it("tanggal: tidak ada, format salah, tanggal mustahil → 422", async () => {
    for (const date of [undefined, "", "2026/02/01", "01-02-2026", "2026-2-1", "2026-02-30", "2026-13-01", "2026-00-10", "1800-01-01", "besok", 20260201, null]) {
      const r = await post({ ...base(), date });
      expect(r.status, JSON.stringify(date)).toBe(422);
    }
    expect((await post({ ...base(), date: "2024-02-29" })).status).toBe(201);
  });

  it("type tidak dikenal / INVESTMENT / DEBT tidak bisa dibuat lewat endpoint umum; uuid salah → 422", async () => {
    for (const type of ["INVESTMENT", "DEBT", "income", "FOO", undefined]) {
      expect((await post({ ...base(), type })).status, String(type)).toBe(422);
    }
    expect((await post({ ...base(), accountId: "bukan-uuid" })).status).toBe(422);
    expect((await post({ ...base(), categoryId: undefined })).status).toBe(422);
  });

  it("transfer ke akun yang sama → 422", async () => {
    const r = await post({ type: "TRANSFER", fromAccountId: A.account, toAccountId: A.account, amount: "1", date: "2026-02-01" });
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.error.details)).toContain("toAccountId");
  });

  it("fee negatif atau tidak valid → 422", async () => {
    for (const fee of ["-1", "abc", "1e2"]) {
      const r = await post({ type: "TRANSFER", fromAccountId: A.account, toAccountId: A.wallet, amount: "1", fee, date: "2026-02-01" });
      expect(r.status, fee).toBe(422);
    }
  });

  it("idempotencyKey: terlalu pendek, karakter terlarang, terlalu panjang → 422", async () => {
    for (const idempotencyKey of ["short", "spasi tidak boleh", "a".repeat(101), "emoji-😀-key-0001", 12345678]) {
      expect((await post({ ...base(), idempotencyKey })).status, String(idempotencyKey)).toBe(422);
    }
  });

  it("deskripsi >255 dan catatan >2000 karakter → 422", async () => {
    expect((await post({ ...base(), description: "x".repeat(256) })).status).toBe(422);
    expect((await post({ ...base(), notes: "x".repeat(2001) })).status).toBe(422);
    expect((await post({ ...base(), description: "x".repeat(255), notes: "y".repeat(2000) })).status).toBe(201);
  });

  it("body bukan JSON / Content-Type salah / kosong / terlalu besar", async () => {
    const mk = (init: { body?: string; type?: string }) =>
      txRoute.POST(
        new NextRequest("http://localhost:3000/api/v1/transactions", {
          method: "POST",
          headers: { cookie: A.cookie, origin: "http://localhost:3000", ...(init.type ? { "content-type": init.type } : {}) },
          body: init.body,
        }),
        { params: Promise.resolve({}) },
      );
    expect((await mk({ body: "{bukan json", type: "application/json" })).status).toBe(400);
    expect((await mk({ body: JSON.stringify(base()), type: "text/plain" })).status).toBe(400);
    expect((await mk({ body: JSON.stringify(base()) })).status).toBe(400);
    expect((await mk({ type: "application/json" })).status).toBe(422);
    expect((await mk({ body: JSON.stringify({ ...base(), notes: "x".repeat(1_100_000) }), type: "application/json" })).status).toBe(413);
  });

  it("query daftar: page/pageSize/sort/type/tanggal/nominal/deleted tidak valid → 422", async () => {
    const bad = [
      "page=0",
      "page=abc",
      "page=100001",
      "pageSize=0",
      "pageSize=101",
      "sort=random",
      "type=FOO",
      "type=INCOME,FOO",
      "from=2026-02-30",
      "from=2026-03-01&to=2026-02-01",
      "minAmount=-1",
      "minAmount=1e3",
      "minAmount=100&maxAmount=50",
      "deleted=maybe",
      "accountId=bukan-uuid",
      "categoryId=123",
      `q=${"x".repeat(101)}`,
    ];
    for (const qs of bad) {
      const r = await call(txRoute.GET, `/api/v1/transactions?${qs}`, { cookie: A.cookie });
      expect(r.status, qs).toBe(422);
    }
    const good = await call(txRoute.GET, "/api/v1/transactions?type=income,expense&sort=amount_desc&pageSize=100&q=%25", { cookie: A.cookie });
    expect(good.status).toBe(200);
  });

  it("query akun/kategori/cek saldo tidak valid → 422", async () => {
    expect((await call(accountsRoute.GET, "/api/v1/accounts?includeArchived=yes", { cookie: A.cookie })).status).toBe(422);
    expect((await call(categoriesRoute.GET, "/api/v1/categories?kind=FOO", { cookie: A.cookie })).status).toBe(422);
    expect((await call(balanceChecksRoute.GET, "/api/v1/balance-checks?limit=0", { cookie: A.cookie })).status).toBe(422);
    expect((await call(balanceChecksRoute.GET, "/api/v1/balance-checks?limit=101", { cookie: A.cookie })).status).toBe(422);
    expect((await call(balanceChecksRoute.GET, "/api/v1/balance-checks?accountId=x", { cookie: A.cookie })).status).toBe(422);
  });

  it("body akun/kategori tidak valid → 422", async () => {
    const acc = (body: unknown) => call(accountsRoute.POST, "/api/v1/accounts", { cookie: A.cookie, method: "POST", body });
    expect((await acc({ name: "", type: "BANK" })).status).toBe(422);
    expect((await acc({ name: "x".repeat(101), type: "BANK" })).status).toBe(422);
    expect((await acc({ name: "Z1", type: "CRYPTO" })).status).toBe(422);
    expect((await acc({ name: "Z2", type: "BANK", currency: "RUPIAH" })).status).toBe(422);
    expect((await acc({ name: "Z3", type: "BANK", openingBalance: "1e3" })).status).toBe(422);
    expect((await acc({ name: "Z4", type: "BANK", openingBalance: "10", openingDate: "2026-02-31" })).status).toBe(422);
    expect((await call(accountItem.PATCH, "", { cookie: A.cookie, method: "PATCH", id: A.account, body: {} })).status).toBe(422);
    const cat = (body: unknown) => call(categoriesRoute.POST, "/api/v1/categories", { cookie: A.cookie, method: "POST", body });
    expect((await cat({ name: "", kind: "EXPENSE" })).status).toBe(422);
    expect((await cat({ name: "K", kind: "TRANSFER" })).status).toBe(422);
    expect((await cat({ name: "K", kind: "EXPENSE", parentId: "bukan-uuid" })).status).toBe(422);
    expect((await call(categoryItem.PATCH, "", { cookie: A.cookie, method: "PATCH", id: A.category, body: {} })).status).toBe(422);
  });

  it("body cek saldo & quick tidak valid → 422", async () => {
    const chk = (body: unknown) => call(balanceChecksRoute.POST, "/api/v1/balance-checks", { cookie: A.cookie, method: "POST", body });
    expect((await chk({ accountId: A.account, actualBalance: "1e3" })).status).toBe(422);
    expect((await chk({ accountId: A.account })).status).toBe(422);
    expect((await chk({ actualBalance: "1" })).status).toBe(422);
    expect((await chk({ accountId: A.account, actualBalance: "1", checkedDate: "kemarin" })).status).toBe(422);
    const quick = (body: unknown) => call(quickTxRoute.POST, "/api/v1/quick/transactions", { bearer: A.token, method: "POST", body });
    expect((await quick({ account: "A-BCA" })).status).toBe(422);
    expect((await quick({ amount: "abc", account: "A-BCA" })).status).toBe(422);
    expect((await quick({ amount: "1000" })).status).toBe(422);
    expect((await quick({ amount: "1000", account: "A-BCA", type: "transfer" })).status).toBe(422);
    expect((await quick({ amount: 12.5, account: "A-BCA" })).status).toBe(422);
  });

  it("segmen [id] bukan UUID diperlakukan sebagai tidak ada (404) di semua route", async () => {
    const c = { cookie: A.cookie };
    for (const id of ["123", "bukan-uuid", "../../etc/passwd", "00000000-0000-0000-0000-00000000000z"]) {
      const results = await Promise.all([
        call(accountItem.GET, "", { ...c, id }),
        call(accountItem.PATCH, "", { ...c, method: "PATCH", id, body: { name: "x" } }),
        call(accountItem.DELETE, "", { ...c, method: "DELETE", id }),
        call(accountArchive.POST, "", { ...c, method: "POST", id }),
        call(accountArchive.DELETE, "", { ...c, method: "DELETE", id }),
        call(categoryItem.PATCH, "", { ...c, method: "PATCH", id, body: { name: "x" } }),
        call(categoryItem.DELETE, "", { ...c, method: "DELETE", id }),
        call(categoryArchive.POST, "", { ...c, method: "POST", id }),
        call(categoryArchive.DELETE, "", { ...c, method: "DELETE", id }),
        call(txItem.GET, "", { ...c, id }),
        call(txItem.PUT, "", { ...c, method: "PUT", id, body: { type: "ADJUSTMENT", accountId: A.account, amount: "1", date: "2026-02-01" } }),
        call(txItem.DELETE, "", { ...c, method: "DELETE", id }),
        call(txRestore.POST, "", { ...c, method: "POST", id }),
        call(txAttachments.GET, "", { ...c, id }),
        call(attachmentItem.GET, "", { ...c, id }),
        call(attachmentItem.DELETE, "", { ...c, method: "DELETE", id }),
      ]);
      results.forEach((r, i) => expect(r.status, `${id} #${i}`).toBe(404));
    }
    const up = await callUpload(txAttachments.POST, "", { ...c, id: "bukan-uuid" }, { name: "x.jpg", bytes: JPEG() });
    expect(up.status).toBe(404);
  });

  it("UUID valid yang tidak ada → 404", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect((await call(txItem.GET, "", { cookie: A.cookie, id })).status).toBe(404);
    expect((await call(accountItem.GET, "", { cookie: A.cookie, id })).status).toBe(404);
    expect((await call(attachmentItem.GET, "", { cookie: A.cookie, id })).status).toBe(404);
  });
});
