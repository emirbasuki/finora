import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { dateOnly } from "@/lib/dates";
import { toAppError } from "@/server/lib/errors";
import { catchError, createLedgerTransaction, createTestUser, db, deleteTestUser, type TestWorld } from "../support/factories";

let w: TestWorld;

beforeAll(async () => {
  w = await createTestUser("constraints");
});

afterAll(async () => {
  await deleteTestUser(w.userId);
  await db.$disconnect();
});

describe("unique", () => {
  it("idempotency key duplikat untuk user yang sama ditolak -> CONFLICT", async () => {
    const base = { userId: w.userId, type: "ADJUSTMENT" as const, transactionDate: new Date("2026-12-01T00:00:00Z"), idempotencyKey: "k1" };
    // header saja akan melanggar ledger; uji unique lewat satu transaksi DB lengkap
    await createLedgerTransaction({ userId: w.userId, type: "ADJUSTMENT", date: dateOnly("2026-12-01"), entries: [{ accountId: w.bank, amount: "1" }] });
    await db.$transaction(async (tx) => {
      const h = await tx.transaction.create({ data: { ...base, description: "a" } });
      await tx.transactionEntry.create({
        data: { transactionId: h.id, userId: w.userId, accountId: w.bank, amount: "1", transactionDate: base.transactionDate },
      });
    });
    const err = await catchError(() =>
      db.$transaction(async (tx) => {
        const h = await tx.transaction.create({ data: { ...base, description: "b" } });
        await tx.transactionEntry.create({
          data: { transactionId: h.id, userId: w.userId, accountId: w.bank, amount: "1", transactionDate: base.transactionDate },
        });
      }),
    );
    expect(err).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((err as Prisma.PrismaClientKnownRequestError).code).toBe("P2002");
    const app = toAppError(err);
    expect(app.code).toBe("CONFLICT");
    expect(app.status).toBe(409);
  });

  it("idempotency key yang sama boleh dipakai user lain", async () => {
    const other = await createTestUser("constraints-other");
    try {
      const date = new Date("2026-12-01T00:00:00Z");
      await db.$transaction(async (tx) => {
        const h = await tx.transaction.create({
          data: { userId: other.userId, type: "ADJUSTMENT", transactionDate: date, description: "x", idempotencyKey: "k1" },
        });
        await tx.transactionEntry.create({
          data: { transactionId: h.id, userId: other.userId, accountId: other.bank, amount: "1", transactionDate: date },
        });
      });
    } finally {
      await deleteTestUser(other.userId);
    }
  });

  it("kategori induk duplikat dengan huruf berbeda ditolak -> CONFLICT", async () => {
    await db.category.create({ data: { userId: w.userId, name: "Belanja", kind: "EXPENSE" } });
    const err = await catchError(() => db.category.create({ data: { userId: w.userId, name: "belanja", kind: "EXPENSE" } }));
    expect((err as Prisma.PrismaClientKnownRequestError).code).toBe("P2002");
    expect(toAppError(err).code).toBe("CONFLICT");
  });

  it("nama kategori sama boleh di bawah induk berbeda atau milik user lain", async () => {
    const parent = await db.category.create({ data: { userId: w.userId, name: "Transportasi", kind: "EXPENSE" } });
    await db.category.create({ data: { userId: w.userId, name: "Belanja", kind: "EXPENSE", parentId: parent.id } });
    const other = await createTestUser("constraints-cat");
    try {
      await db.category.create({ data: { userId: other.userId, name: "BELANJA", kind: "EXPENSE" } });
    } finally {
      await deleteTestUser(other.userId);
    }
  });

  it("nama akun duplikat untuk user yang sama ditolak", async () => {
    const err = await catchError(() => db.account.create({ data: { userId: w.userId, name: "BCA", type: "BANK" } }));
    expect(toAppError(err).code).toBe("CONFLICT");
  });

  it("email user duplikat ditolak dan constraint tercantum di details", async () => {
    const existing = await db.user.findUniqueOrThrow({ where: { id: w.userId } });
    const err = await catchError(() => db.user.create({ data: { name: "Dup", email: existing.email } }));
    const app = toAppError(err);
    expect(app.code).toBe("CONFLICT");
    expect(JSON.stringify(app.details)).toContain("email");
  });
});

describe("pemetaan error nyata DB ke AppError", () => {
  it("P2025 (record tidak ada) -> NOT_FOUND 404", async () => {
    const err = await catchError(() => db.account.update({ where: { id: "00000000-0000-4000-8000-000000000000" }, data: { name: "x" } }));
    expect((err as Prisma.PrismaClientKnownRequestError).code).toBe("P2025");
    const app = toAppError(err);
    expect(app.code).toBe("NOT_FOUND");
    expect(app.status).toBe(404);
  });

  it("findUniqueOrThrow pada id tidak ada -> NOT_FOUND", async () => {
    const err = await catchError(() => db.user.findUniqueOrThrow({ where: { id: "00000000-0000-4000-8000-000000000000" } }));
    expect(toAppError(err).code).toBe("NOT_FOUND");
  });

  it("pesan error yang dikirim ke klien tidak membocorkan SQL/nama tabel internal", async () => {
    const err = await catchError(() => db.category.create({ data: { userId: w.userId, name: "BELANJA", kind: "EXPENSE" } }));
    const json = JSON.stringify(toAppError(err).toJSON());
    expect(json).not.toMatch(/INSERT|SELECT|prisma/i);
  });
});

describe("CHECK lain", () => {
  it("kategori tidak boleh menjadi induk dirinya sendiri", async () => {
    const c = await db.category.create({ data: { userId: w.userId, name: "Self", kind: "EXPENSE" } });
    const err = await catchError(() => db.category.update({ where: { id: c.id }, data: { parentId: c.id } }));
    const app = toAppError(err);
    expect(app.code).toBe("CONSTRAINT_VIOLATION");
    expect(app.details).toEqual({ constraint: "categories_not_self_parent_chk" });
  });

  it("budget CUSTOM tanpa end_date ditolak", async () => {
    const err = await catchError(() =>
      db.budget.create({
        data: { userId: w.userId, name: "b", periodType: "CUSTOM", startDate: new Date("2026-12-01T00:00:00Z"), amount: "100" },
      }),
    );
    expect(toAppError(err).code).toBe("CONSTRAINT_VIOLATION");
  });

  it("balance check dengan difference salah ditolak", async () => {
    const err = await catchError(() =>
      db.balanceCheck.create({
        data: {
          userId: w.userId,
          accountId: w.bank,
          checkedDate: new Date("2026-12-01T00:00:00Z"),
          actualBalance: "100",
          computedBalance: "90",
          difference: "5",
          status: "UNRESOLVED",
        },
      }),
    );
    expect(toAppError(err).code).toBe("CONSTRAINT_VIOLATION");
  });
});

describe("hapus user", () => {
  it("cascade menghapus seluruh data milik user, tidak menyentuh user lain", async () => {
    const victim = await createTestUser("cascade-victim");
    const bystander = await createTestUser("cascade-bystander");
    try {
      await createLedgerTransaction({
        userId: victim.userId,
        type: "TRANSFER",
        date: dateOnly("2026-12-10"),
        entries: [
          { accountId: victim.bank, amount: "-100" },
          { accountId: victim.wallet, amount: "100" },
        ],
      });
      await createLedgerTransaction({
        userId: victim.userId,
        type: "EXPENSE",
        date: dateOnly("2026-12-10"),
        entries: [{ accountId: victim.wallet, amount: "-10", categoryId: victim.foodCategory }],
      });
      const inv = await db.investment.create({
        data: { userId: victim.userId, accountId: victim.bank, assetClass: "ID_STOCK", name: "BBCA", symbol: "BBCA", unit: "SHARE" },
      });
      await db.investmentTransaction.create({
        data: { investmentId: inv.id, userId: victim.userId, type: "BUY", tradeDate: new Date("2026-12-01T00:00:00Z"), quantity: "1", price: "1", grossAmount: "1" },
      });
      await createLedgerTransaction({
        userId: bystander.userId,
        type: "ADJUSTMENT",
        date: dateOnly("2026-12-10"),
        entries: [{ accountId: bystander.bank, amount: "7" }],
      });

      await db.user.delete({ where: { id: victim.userId } });

      const where = { userId: victim.userId };
      expect(await db.user.count({ where: { id: victim.userId } })).toBe(0);
      expect(await db.account.count({ where })).toBe(0);
      expect(await db.category.count({ where })).toBe(0);
      expect(await db.transaction.count({ where })).toBe(0);
      expect(await db.transactionEntry.count({ where })).toBe(0);
      expect(await db.investment.count({ where })).toBe(0);
      expect(await db.investmentTransaction.count({ where })).toBe(0);

      expect(await db.transactionEntry.count({ where: { userId: bystander.userId } })).toBe(1);
      expect(await db.account.count({ where: { userId: bystander.userId } })).toBe(2);
    } finally {
      await deleteTestUser(victim.userId);
      await deleteTestUser(bystander.userId);
    }
  });
});
