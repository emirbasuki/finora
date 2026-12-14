import { afterAll, describe, expect, it } from "vitest";
import { setAccountArchived } from "@/server/modules/accounts/accounts.service";
import { createRecurringSchema, updateRecurringSchema } from "@/server/modules/recurring/recurring.schema";
import {
  createRecurring,
  deleteRecurring,
  getRecurring,
  listRecurring,
  runRecurringForUser,
  updateRecurring,
} from "@/server/modules/recurring/recurring.service";
import { deleteTransaction } from "@/server/modules/transactions/transactions.service";
import { catchError } from "../support/factories";
import { balance, catId, d, db, liveTxCount, makeUser, mkAccount, removeUsers } from "../support/finance";

const users: string[] = [];
afterAll(async () => {
  await removeUsers(users);
  await db.$disconnect();
});

const TODAY = d("2026-06-15");

async function world() {
  const userId = await makeUser("rec");
  users.push(userId);
  const bank = (await mkAccount(userId, "BCA", { opening: "10000000", openingDate: "2026-01-01" })).id;
  const savings = (await mkAccount(userId, "Tabungan", { type: "SAVINGS" })).id;
  const bills = await catId(userId, "Tagihan & Utilitas");
  const salary = await catId(userId, "Gaji");
  return { userId, bank, savings, bills, salary };
}
type World = Awaited<ReturnType<typeof world>>;

/** Input mentah (string) yang diparse skema seperti route. */
const expenseRule = (w: World, extra: Record<string, unknown> = {}) =>
  createRecurringSchema.parse({
    type: "EXPENSE",
    accountId: w.bank,
    categoryId: w.bills,
    amount: "100000",
    description: "Iuran",
    frequency: "MONTHLY",
    startDate: "2026-03-10",
    ...extra,
  });

const generated = (recurringId: string) =>
  db.transaction.findMany({ where: { recurringId }, orderBy: { transactionDate: "asc" } });
const dates = async (recurringId: string) => (await generated(recurringId)).map((t) => t.transactionDate.toISOString().slice(0, 10));

describe("skema", () => {
  it("menolak endDate sebelum startDate, interval 0, dan transfer ke akun yang sama", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const base = { amount: "1000", description: "x", frequency: "MONTHLY", startDate: "2026-03-10" };
    expect(createRecurringSchema.safeParse({ type: "EXPENSE", accountId: id, categoryId: id, ...base, endDate: "2026-03-01" }).success).toBe(false);
    expect(createRecurringSchema.safeParse({ type: "EXPENSE", accountId: id, categoryId: id, ...base, interval: 0 }).success).toBe(false);
    expect(createRecurringSchema.safeParse({ type: "TRANSFER", fromAccountId: id, toAccountId: id, ...base }).success).toBe(false);
    expect(createRecurringSchema.parse({ type: "EXPENSE", accountId: id, categoryId: id, ...base }).backfill).toBe(false);
  });

  it("PATCH: { isActive } saja diterima; field asing ditolak", () => {
    expect(updateRecurringSchema.safeParse({ isActive: false }).success).toBe(true);
    expect(updateRecurringSchema.safeParse({ isActive: false, foo: 1 }).success).toBe(false);
  });
});

describe("pembuatan & jadwal", () => {
  it("tanpa backfill: kejadian lampau dilewati, mulai dari jadwal berikutnya", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { startDate: "2026-01-31" }), { today: TODAY });
    expect(r.nextRunDate).toBe("2026-06-30");
    expect(r.status).toBe("ACTIVE");
    expect((await runRecurringForUser(w.userId, { today: TODAY })).created).toBe(0);
    expect(await dates(r.id)).toEqual([]);
  });

  it("startDate hari ini: langsung dibuat saat disimpan", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { startDate: TODAY }), { today: TODAY });
    expect(await dates(r.id)).toEqual(["2026-06-15"]);
    expect(r.nextRunDate).toBe("2026-07-15");
    expect(await balance(w.userId, w.bank)).toBe("9900000.0000");
  });

  it("backfill membuat semua kejadian lampau; dijalankan dua kali jumlahnya sama", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { backfill: true }), { today: TODAY });
    expect(await dates(r.id)).toEqual(["2026-03-10", "2026-04-10", "2026-05-10", "2026-06-10"]);
    const again = await runRecurringForUser(w.userId, { today: TODAY });
    expect(again.created).toBe(0);
    expect(await runRecurringForUser(w.userId, { today: TODAY })).toMatchObject({ created: 0 });
    expect((await generated(r.id)).length).toBe(4);
    expect(await balance(w.userId, w.bank)).toBe("9600000.0000");
    expect((await getRecurring(w.userId, r.id)).nextRunDate).toBe("2026-07-10");
  });

  it("transaksi hasil job bersumber RECURRING, berkategori, dan tercatat di audit", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { startDate: TODAY }), { today: TODAY });
    const [t] = await db.transaction.findMany({ where: { recurringId: r.id }, include: { entries: true } });
    expect(t!.source).toBe("RECURRING");
    expect(t!.entries[0]!.categoryId).toBe(w.bills);
    expect(await db.auditLog.count({ where: { userId: w.userId, entityType: "recurring", entityId: r.id, action: "CREATE" } })).toBe(1);
  });

  it("dua run bersamaan tidak menggandakan transaksi", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { frequency: "WEEKLY", startDate: "2026-05-04", backfill: true }), {
      today: d("2026-05-03"), // belum jatuh tempo saat dibuat
    });
    expect(await dates(r.id)).toEqual([]);
    const results = await Promise.all([
      runRecurringForUser(w.userId, { today: TODAY }),
      runRecurringForUser(w.userId, { today: TODAY }),
      runRecurringForUser(w.userId, { today: TODAY }),
    ]);
    expect(await dates(r.id)).toEqual([
      "2026-05-04", "2026-05-11", "2026-05-18", "2026-05-25", "2026-06-01", "2026-06-08", "2026-06-15",
    ]);
    expect(results.reduce((n, x) => n + x.created, 0)).toBe(7);
    expect(await liveTxCount(w.userId)).toBe(8); // 7 + saldo awal
  });

  it("endDate menghentikan pembuatan; status FINISHED", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { startDate: "2026-01-10", endDate: "2026-03-10", backfill: true }), {
      today: TODAY,
    });
    expect(await dates(r.id)).toEqual(["2026-01-10", "2026-02-10", "2026-03-10"]);
    expect((await getRecurring(w.userId, r.id)).status).toBe("FINISHED");
    expect((await runRecurringForUser(w.userId, { today: d("2027-01-01") })).created).toBe(0);
  });

  it("batas maxPerRule: sisanya dilanjutkan di run berikutnya", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { frequency: "DAILY", startDate: "2026-06-10", backfill: true }), {
      today: d("2026-06-09"),
    });
    await runRecurringForUser(w.userId, { today: TODAY, maxPerRule: 3 });
    expect((await generated(r.id)).length).toBe(3);
    await runRecurringForUser(w.userId, { today: TODAY, maxPerRule: 3 });
    expect((await generated(r.id)).length).toBe(6);
  });
});

describe("transaksi generate yang dihapus", () => {
  it("tidak dibuat ulang walau jadwal dijalankan lagi", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { backfill: true }), { today: TODAY });
    const [first] = await generated(r.id);
    await deleteTransaction(w.userId, first!.id);

    // Simulasi job menjalankan ulang kejadian itu.
    await db.recurringTransaction.update({ where: { id: r.id }, data: { nextRunDate: first!.transactionDate } });
    const run = await runRecurringForUser(w.userId, { today: TODAY });
    expect(run.created).toBe(0);
    expect((await generated(r.id)).length).toBe(4);
    expect(await db.transaction.count({ where: { recurringId: r.id, deletedAt: null } })).toBe(3);
    expect((await getRecurring(w.userId, r.id)).nextRunDate).toBe("2026-07-10");
  });
});

describe("jeda & lanjutkan", () => {
  it("jeda menghentikan pembuatan; lanjutkan melewati kejadian yang terlewat", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { startDate: "2026-06-10", backfill: true }), { today: TODAY });
    expect(await dates(r.id)).toEqual(["2026-06-10"]);

    const paused = await updateRecurring(w.userId, r.id, updateRecurringSchema.parse({ isActive: false }), { today: TODAY });
    expect(paused.status).toBe("PAUSED");
    expect((await runRecurringForUser(w.userId, { today: d("2026-09-20") })).created).toBe(0);

    const resumed = await updateRecurring(w.userId, r.id, updateRecurringSchema.parse({ isActive: true }), { today: d("2026-09-20") });
    expect(resumed.status).toBe("ACTIVE");
    // Juli/Agustus/September(10) terlewat dan tidak dibuat; lanjut dari 10 Okt.
    expect(resumed.nextRunDate).toBe("2026-10-10");
    expect(await dates(r.id)).toEqual(["2026-06-10"]);
  });

  it("mengubah jadwal: lanjut setelah transaksi terakhir dan tidak lampau", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { backfill: true }), { today: TODAY });
    const updated = await updateRecurring(
      w.userId,
      r.id,
      updateRecurringSchema.parse({
        type: "EXPENSE",
        accountId: w.bank,
        categoryId: w.bills,
        amount: "250000",
        description: "Iuran baru",
        frequency: "WEEKLY",
        interval: 2,
        startDate: "2026-06-01",
      }),
      { today: TODAY },
    );
    // Transaksi terakhir 10 Jun, hari ini 15 Jun: kejadian dua-mingguan pertama ≥ 15 Jun = 15 Jun.
    expect(updated.amount).toBe("250000.0000");
    expect(updated.frequency).toBe("WEEKLY");
    expect((await dates(r.id)).at(-1)).toBe("2026-06-15");
    expect(updated.nextRunDate).toBe("2026-06-29");
  });

  it("jenis tidak bisa diubah", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { startDate: "2026-08-01" }), { today: TODAY });
    const err = await catchError(() =>
      updateRecurring(
        w.userId,
        r.id,
        updateRecurringSchema.parse({ type: "INCOME", accountId: w.bank, categoryId: w.salary, amount: "1", description: "x", frequency: "MONTHLY", startDate: "2026-08-01" }),
      ),
    );
    expect(err).toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("akun/kategori diarsipkan", () => {
  it("aturan dijeda + notifikasi SYSTEM (sekali saja)", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { startDate: "2026-06-20" }), { today: TODAY });
    await setAccountArchived(w.userId, w.bank, true);

    const run = await runRecurringForUser(w.userId, { today: d("2026-06-20") });
    expect(run).toMatchObject({ created: 0, paused: 1 });
    const after = await getRecurring(w.userId, r.id);
    expect(after.status).toBe("PAUSED");
    expect(await dates(r.id)).toEqual([]);

    const notes = await db.notification.findMany({ where: { userId: w.userId, type: "SYSTEM" } });
    expect(notes).toHaveLength(1);
    expect(notes[0]!.dedupeKey).toBe(`recurring-paused:${r.id}:2026-06-20`);
    expect(notes[0]!.title).toContain("dijeda");

    // Sudah dijeda: run berikutnya tidak memproses dan tidak menambah notifikasi.
    await runRecurringForUser(w.userId, { today: d("2026-06-21") });
    expect(await db.notification.count({ where: { userId: w.userId, type: "SYSTEM" } })).toBe(1);
  });

  it("kategori diarsipkan juga menjeda aturan", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { startDate: "2026-06-20" }), { today: TODAY });
    await db.category.update({ where: { id: w.bills }, data: { archivedAt: new Date() } });
    expect(await runRecurringForUser(w.userId, { today: d("2026-06-20") })).toMatchObject({ paused: 1 });
    expect((await getRecurring(w.userId, r.id)).isActive).toBe(false);
  });
});

describe("TRANSFER", () => {
  it("memindahkan saldo, tanpa kategori, tanpa biaya", async () => {
    const w = await world();
    const r = await createRecurring(
      w.userId,
      createRecurringSchema.parse({
        type: "TRANSFER",
        fromAccountId: w.bank,
        toAccountId: w.savings,
        amount: "500000",
        description: "Nabung bulanan",
        frequency: "MONTHLY",
        startDate: "2026-04-01",
        backfill: true,
      }),
      { today: TODAY },
    );
    expect(await dates(r.id)).toEqual(["2026-04-01", "2026-05-01", "2026-06-01"]);
    expect(await balance(w.userId, w.bank)).toBe("8500000.0000");
    expect(await balance(w.userId, w.savings)).toBe("1500000.0000");
    const txs = await db.transaction.findMany({ where: { recurringId: r.id }, include: { entries: true, children: true } });
    for (const t of txs) {
      expect(t.type).toBe("TRANSFER");
      expect(t.children).toHaveLength(0);
      expect(t.entries.every((e) => e.categoryId === null)).toBe(true);
    }
    expect(r.toAccountName).toBe("Tabungan");
  });
});

describe("notifikasi RECURRING_CREATED", () => {
  it("satu per aturan per run", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { backfill: true }), { today: TODAY });
    const own = () => db.notification.findMany({ where: { userId: w.userId, type: "RECURRING_CREATED" } });
    let notes = await own();
    expect(notes).toHaveLength(1); // 4 transaksi, 1 notifikasi
    expect(notes[0]!.dedupeKey).toBe(`recurring:${r.id}:2026-06-10`);

    await runRecurringForUser(w.userId, { today: d("2026-07-10") });
    notes = await own();
    expect(notes).toHaveLength(2);
    // Run tanpa kejadian baru tidak menambah notifikasi.
    await runRecurringForUser(w.userId, { today: d("2026-07-10") });
    expect(await own()).toHaveLength(2);
  });
});

describe("hapus & isolasi user", () => {
  it("hapus aturan: transaksi yang sudah dibuat tetap ada", async () => {
    const w = await world();
    const r = await createRecurring(w.userId, expenseRule(w, { backfill: true }), { today: TODAY });
    const before = await liveTxCount(w.userId);
    await deleteRecurring(w.userId, r.id);
    expect(await liveTxCount(w.userId)).toBe(before);
    expect(await db.transaction.count({ where: { userId: w.userId, recurringId: r.id } })).toBe(0);
    expect(await catchError(() => getRecurring(w.userId, r.id))).toMatchObject({ code: "NOT_FOUND" });
  });

  it("user lain tidak bisa melihat, mengubah, menghapus, atau menjalankan aturan", async () => {
    const a = await world();
    const b = await world();
    const r = await createRecurring(a.userId, expenseRule(a, { startDate: "2026-06-20" }), { today: TODAY });

    expect(await listRecurring(b.userId)).toEqual([]);
    expect(await catchError(() => getRecurring(b.userId, r.id))).toMatchObject({ code: "NOT_FOUND" });
    expect(await catchError(() => updateRecurring(b.userId, r.id, updateRecurringSchema.parse({ isActive: false })))).toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await catchError(() => deleteRecurring(b.userId, r.id))).toMatchObject({ code: "NOT_FOUND" });
    // Memakai akun milik A saat membuat aturan untuk B ditolak.
    expect(await catchError(() => createRecurring(b.userId, expenseRule(a, { startDate: "2026-06-20" }), { today: TODAY }))).toMatchObject({
      code: "NOT_FOUND",
    });
    // Run milik B tidak menyentuh aturan A.
    await runRecurringForUser(b.userId, { today: d("2026-06-20") });
    expect(await dates(r.id)).toEqual([]);
    await runRecurringForUser(a.userId, { today: d("2026-06-20") });
    expect(await dates(r.id)).toEqual(["2026-06-20"]);
  });
});
