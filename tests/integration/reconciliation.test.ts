import { afterAll, describe, expect, it } from "vitest";
import { addDays, today } from "@/lib/dates";
import { setAccountArchived } from "@/server/modules/accounts/accounts.service";
import { createBalanceCheckSchema } from "@/server/modules/reconciliation/reconciliation.schema";
import {
  createBalanceCheck,
  getReconciliationOverview,
  listBalanceChecks,
} from "@/server/modules/reconciliation/reconciliation.service";
import { catchError } from "../support/factories";
import { balance, catId, db, makeUser, mkAccount, mkTx, removeUsers } from "../support/finance";

const users: string[] = [];
afterAll(async () => {
  await removeUsers(users);
  await db.$disconnect();
});

async function world() {
  const userId = await makeUser("rec");
  users.push(userId);
  const bank = (await mkAccount(userId, "BCA")).id;
  const other = (await mkAccount(userId, "GoPay", { type: "EWALLET" })).id;
  const salary = await catId(userId, "Gaji");
  const food = await catId(userId, "Makan di Luar", "Makanan & Minuman");
  await mkTx(userId, { type: "INCOME", accountId: bank, categoryId: salary, amount: "1000000", date: "2026-02-01" });
  await mkTx(userId, { type: "EXPENSE", accountId: bank, categoryId: food, amount: "250000", date: "2026-02-10" });
  return { userId, bank, other, salary, food };
}
type World = Awaited<ReturnType<typeof world>>;

const check = (w: World, raw: Record<string, unknown>) =>
  createBalanceCheck(w.userId, createBalanceCheckSchema.parse({ accountId: w.bank, ...raw }));

describe("cek saldo (rekonsiliasi)", () => {
  it("MATCHED bila saldo asli sama dengan hasil ledger; tidak membuat transaksi", async () => {
    const w = await world();
    const c = await check(w, { checkedDate: "2026-02-15", actualBalance: "750000" });
    expect(c).toMatchObject({
      status: "MATCHED",
      computedBalance: "750000.0000",
      actualBalance: "750000.0000",
      difference: "0.0000",
      adjustmentTransactionId: null,
      checkedDate: "2026-02-15",
      accountName: "BCA",
    });
    expect(await db.transaction.count({ where: { userId: w.userId } })).toBe(2);
  });

  it("MATCHED walau adjust: true bila tidak ada selisih", async () => {
    const w = await world();
    const c = await check(w, { checkedDate: "2026-02-15", actualBalance: "750000", adjust: true });
    expect(c.status).toBe("MATCHED");
    expect(await db.transaction.count({ where: { userId: w.userId } })).toBe(2);
  });

  it("UNRESOLVED: selisih dicatat tetapi saldo tidak diubah", async () => {
    const w = await world();
    const c = await check(w, { checkedDate: "2026-02-15", actualBalance: "700000" });
    expect(c).toMatchObject({ status: "UNRESOLVED", difference: "-50000.0000", adjustmentTransactionId: null });
    expect(await balance(w.userId, w.bank)).toBe("750000.0000");
    expect(await db.transaction.count({ where: { userId: w.userId } })).toBe(2);
  });

  it("ADJUSTED: dibuat ADJUSTMENT sebesar selisih sehingga saldo = saldo asli", async () => {
    const w = await world();
    const c = await check(w, { checkedDate: "2026-02-15", actualBalance: "800000", adjust: true, notes: "ketemu uang" });
    expect(c).toMatchObject({ status: "ADJUSTED", difference: "50000.0000", notes: "ketemu uang" });
    expect(c.adjustmentTransactionId).toBeTruthy();
    expect(await balance(w.userId, w.bank, "2026-02-15")).toBe("800000.0000");
    expect(await balance(w.userId, w.bank)).toBe("800000.0000");
    const adj = await db.transaction.findUniqueOrThrow({ where: { id: c.adjustmentTransactionId! }, include: { entries: true } });
    expect(adj).toMatchObject({ type: "ADJUSTMENT", source: "SYSTEM" });
    expect(adj.entries[0]!.amount.toFixed(4)).toBe("50000.0000");
    expect(adj.transactionDate.toISOString().slice(0, 10)).toBe("2026-02-15");
  });

  it("ADJUSTED dengan selisih negatif mengurangi saldo", async () => {
    const w = await world();
    const c = await check(w, { checkedDate: "2026-02-15", actualBalance: "600000", adjust: true });
    expect(c.difference).toBe("-150000.0000");
    expect(await balance(w.userId, w.bank)).toBe("600000.0000");
  });

  it("saldo dihitung sampai tanggal cek (transaksi sesudahnya tidak ikut)", async () => {
    const w = await world();
    const c = await check(w, { checkedDate: "2026-02-05", actualBalance: "1000000" });
    expect(c).toMatchObject({ status: "MATCHED", computedBalance: "1000000.0000" });
  });

  it("cek yang lebih baru menjadi STALE setelah ADJUSTED di tanggal lebih lama; yang lebih lama tidak", async () => {
    const w = await world();
    const older = await check(w, { checkedDate: "2026-02-05", actualBalance: "1000000" });
    const newer = await check(w, { checkedDate: "2026-02-20", actualBalance: "750000" });
    expect(newer.status).toBe("MATCHED");
    const adjusted = await check(w, { checkedDate: "2026-02-12", actualBalance: "760000", adjust: true });
    expect(adjusted.status).toBe("ADJUSTED");
    const status = async (id: string) => (await db.balanceCheck.findUniqueOrThrow({ where: { id } })).status;
    expect(await status(newer.id)).toBe("STALE");
    expect(await status(older.id)).toBe("MATCHED");
    expect(await status(adjusted.id)).toBe("ADJUSTED");
  });

  it("UNRESOLVED tidak membuat cek lain STALE", async () => {
    const w = await world();
    const newer = await check(w, { checkedDate: "2026-02-20", actualBalance: "750000" });
    await check(w, { checkedDate: "2026-02-12", actualBalance: "1" });
    expect((await db.balanceCheck.findUniqueOrThrow({ where: { id: newer.id } })).status).toBe("MATCHED");
  });

  it("ADJUSTED di akun A tidak membuat cek akun lain STALE", async () => {
    const w = await world();
    const otherCheck = await createBalanceCheck(
      w.userId,
      createBalanceCheckSchema.parse({ accountId: w.other, checkedDate: "2026-02-20", actualBalance: "0" }),
    );
    await check(w, { checkedDate: "2026-02-12", actualBalance: "760000", adjust: true });
    expect((await db.balanceCheck.findUniqueOrThrow({ where: { id: otherCheck.id } })).status).toBe("MATCHED");
  });

  it("dua cek ADJUSTED bersamaan pada akun yang sama diserialkan: hanya satu penyesuaian dibuat", async () => {
    const w = await world();
    const run = () => check(w, { checkedDate: "2026-02-15", actualBalance: "800000", adjust: true });
    const results = await Promise.all([run(), run()]);
    expect(results.map((r) => r.status).sort()).toEqual(["ADJUSTED", "MATCHED"]);
    expect(await balance(w.userId, w.bank)).toBe("800000.0000");
    expect(await db.transaction.count({ where: { userId: w.userId, type: "ADJUSTMENT" } })).toBe(1);
  });

  it("tanggal di masa depan ditolak (422) dan tidak membuat apa pun", async () => {
    const w = await world();
    const future = addDays(today(), 1);
    expect(await catchError(() => check(w, { checkedDate: future, actualBalance: "1", adjust: true }))).toMatchObject({ status: 422 });
    expect(await db.balanceCheck.count({ where: { userId: w.userId } })).toBe(0);
    expect(await db.transaction.count({ where: { userId: w.userId } })).toBe(2);
  });

  it("tanggal hari ini diterima; tanpa tanggal memakai hari ini", async () => {
    const w = await world();
    expect((await check(w, { checkedDate: today(), actualBalance: "750000" })).checkedDate).toBe(today());
    expect((await check(w, { actualBalance: "750000" })).checkedDate).toBe(today());
  });

  it("akun diarsipkan 422, akun user lain 404", async () => {
    const w = await world();
    const stranger = await world();
    expect(await catchError(() => check(w, { accountId: stranger.bank, actualBalance: "1" }))).toMatchObject({ status: 404 });
    await setAccountArchived(w.userId, w.other, true);
    expect(await catchError(() => check(w, { accountId: w.other, actualBalance: "0" }))).toMatchObject({ status: 422 });
    expect(await db.balanceCheck.count({ where: { userId: w.userId } })).toBe(0);
  });

  it("kartu kredit: saldo asli negatif", async () => {
    const w = await world();
    const card = await mkAccount(w.userId, "Visa", { type: "CREDIT_CARD", opening: "-500000", openingDate: "2026-01-01" });
    const c = await createBalanceCheck(
      w.userId,
      createBalanceCheckSchema.parse({ accountId: card.id, checkedDate: "2026-01-31", actualBalance: "-450000", adjust: true }),
    );
    expect(c).toMatchObject({ status: "ADJUSTED", difference: "50000.0000" });
    expect(await balance(w.userId, card.id)).toBe("-450000.0000");
  });

  it("listBalanceChecks: terbaru dulu, filter akun, limit, dan terisolasi per user", async () => {
    const w = await world();
    const stranger = await world();
    await check(w, { checkedDate: "2026-02-05", actualBalance: "1000000" });
    await check(w, { checkedDate: "2026-02-12", actualBalance: "750000" });
    await createBalanceCheck(w.userId, createBalanceCheckSchema.parse({ accountId: w.other, checkedDate: "2026-02-13", actualBalance: "0" }));
    await check(stranger, { checkedDate: "2026-02-12", actualBalance: "750000" });

    const all = await listBalanceChecks(w.userId);
    expect(all.map((c) => c.checkedDate)).toEqual(["2026-02-13", "2026-02-12", "2026-02-05"]);
    expect((await listBalanceChecks(w.userId, { accountId: w.bank })).length).toBe(2);
    expect((await listBalanceChecks(w.userId, { limit: 1 })).length).toBe(1);
    expect((await listBalanceChecks(w.userId, { accountId: stranger.bank })).length).toBe(0);
  });
});

describe("ringkasan rekonsiliasi", () => {
  it("needsAttention: belum pernah dicek, STALE, UNRESOLVED, atau > 30 hari; tidak bila MATCHED baru", async () => {
    const w = await world();
    const third = (await mkAccount(w.userId, "Cash", { type: "CASH" })).id;
    const fourth = (await mkAccount(w.userId, "Lama", { type: "CASH" })).id;
    const archived = (await mkAccount(w.userId, "Arsip", { type: "CASH" })).id;
    await setAccountArchived(w.userId, archived, true);

    await check(w, { checkedDate: today(), actualBalance: "750000" }); // MATCHED, hari ini
    await createBalanceCheck(w.userId, createBalanceCheckSchema.parse({ accountId: third, checkedDate: today(), actualBalance: "5" })); // UNRESOLVED
    // cek lama (> 30 hari) tetapi MATCHED
    await createBalanceCheck(
      w.userId,
      createBalanceCheckSchema.parse({ accountId: fourth, checkedDate: addDays(today(), -40), actualBalance: "0" }),
    );

    const rows = await getReconciliationOverview(w.userId);
    const byName = Object.fromEntries(rows.map((r) => [r.accountName, r]));
    expect(byName["Arsip"]).toBeUndefined();
    expect(byName["BCA"]).toMatchObject({ needsAttention: false, daysSinceCheck: 0, balance: "750000.0000" });
    expect(byName["BCA"]!.lastCheck!.status).toBe("MATCHED");
    expect(byName["GoPay"]).toMatchObject({ needsAttention: true, lastCheck: null, daysSinceCheck: null });
    expect(byName["Cash"]).toMatchObject({ needsAttention: true });
    expect(byName["Cash"]!.lastCheck!.status).toBe("UNRESOLVED");
    expect(byName["Lama"]).toMatchObject({ needsAttention: true, daysSinceCheck: 40 });

    // transaksi baru pada/sebelum tanggal cek → STALE → perlu perhatian
    await mkTx(w.userId, { type: "EXPENSE", accountId: w.bank, categoryId: w.food, amount: "1", date: today() });
    const after = (await getReconciliationOverview(w.userId)).find((r) => r.accountName === "BCA")!;
    expect(after.lastCheck!.status).toBe("STALE");
    expect(after.needsAttention).toBe(true);
  });

  it("cek terbaru yang dipakai, bukan yang terdahulu", async () => {
    const w = await world();
    await check(w, { checkedDate: "2026-02-05", actualBalance: "1" });
    await check(w, { checkedDate: "2026-02-11", actualBalance: "750000" });
    const row = (await getReconciliationOverview(w.userId)).find((r) => r.accountName === "BCA")!;
    expect(row.lastCheck!.checkedDate).toBe("2026-02-11");
  });

  it("tidak menampilkan akun user lain", async () => {
    const a = await world();
    const b = await world();
    const rows = await getReconciliationOverview(a.userId);
    expect(rows.map((r) => r.accountId).sort()).toEqual([a.bank, a.other].sort());
    expect(rows.map((r) => r.accountId)).not.toContain(b.bank);
  });
});
