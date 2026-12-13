import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dateOnly, fromDbDate } from "@/lib/dates";
import { toAppError } from "@/server/lib/errors";
import { catchError, createLedgerTransaction, createTestUser, db, deleteTestUser, pgErrorInfo, type TestWorld } from "../support/factories";

const DATE = dateOnly("2026-12-10");

let a: TestWorld; // user utama
let b: TestWorld; // user lain, untuk uji isolasi

beforeAll(async () => {
  a = await createTestUser("ledger-a");
  b = await createTestUser("ledger-b");
});

afterAll(async () => {
  await deleteTestUser(a.userId);
  await deleteTestUser(b.userId);
  await db.$disconnect();
});

/** Pelanggaran trigger ledger: kode PostgreSQL 23514 dengan pesan berawalan "ledger:". */
function expectLedgerRejection(err: unknown) {
  const info = pgErrorInfo(err);
  expect(info.originalCode).toBe("23514");
  expect(info.originalMessage).toMatch(/^ledger:/);
}

const countEntries = (userId: string) => db.transactionEntry.count({ where: { userId } });

describe("invariant ledger (trigger, dicek saat COMMIT)", () => {
  it("transfer seimbang lolos dan tersimpan", async () => {
    const tx = await createLedgerTransaction({
      userId: a.userId,
      type: "TRANSFER",
      date: DATE,
      entries: [
        { accountId: a.bank, amount: "-100000" },
        { accountId: a.wallet, amount: "100000" },
      ],
    });
    const entries = await db.transactionEntry.findMany({ where: { transactionId: tx.id } });
    expect(entries).toHaveLength(2);
    expect(entries.reduce((s, e) => s.plus(e.amount), entries[0]!.amount.minus(entries[0]!.amount)).toFixed()).toBe("0");
  });

  it("transfer tidak seimbang ditolak -> LEDGER_VIOLATION, dan tidak ada yang tersimpan", async () => {
    const before = await countEntries(a.userId);
    const err = await catchError(() =>
      createLedgerTransaction({
        userId: a.userId,
        type: "TRANSFER",
        date: DATE,
        description: "tidak seimbang",
        entries: [
          { accountId: a.bank, amount: "-100000" },
          { accountId: a.wallet, amount: "99000" },
        ],
      }),
    );
    expectLedgerRejection(err);
    expect(await countEntries(a.userId)).toBe(before);
    expect(await db.transaction.count({ where: { userId: a.userId, description: "tidak seimbang" } })).toBe(0);
  });

  it("transfer ke akun yang sama ditolak", async () => {
    const err = await catchError(() =>
      createLedgerTransaction({
        userId: a.userId,
        type: "TRANSFER",
        date: DATE,
        entries: [
          { accountId: a.bank, amount: "-5" },
          { accountId: a.bank, amount: "5" },
        ],
      }),
    );
    expectLedgerRejection(err);
  });

  it("transfer dengan kategori ditolak", async () => {
    const err = await catchError(() =>
      createLedgerTransaction({
        userId: a.userId,
        type: "TRANSFER",
        date: DATE,
        entries: [
          { accountId: a.bank, amount: "-5", categoryId: a.foodCategory },
          { accountId: a.wallet, amount: "5" },
        ],
      }),
    );
    expectLedgerRejection(err);
  });

  it("header tanpa entry ditolak", async () => {
    const err = await catchError(() =>
      db.transaction.create({
        data: { userId: a.userId, type: "EXPENSE", transactionDate: new Date("2026-12-10T00:00:00Z"), description: "kosong" },
      }),
    );
    const app = toAppError(err);
    expect(app.code).toBe("LEDGER_VIOLATION");
    expect(await db.transaction.count({ where: { userId: a.userId, description: "kosong" } })).toBe(0);
  });

  it("expense dengan kategori income ditolak", async () => {
    const err = await catchError(() =>
      createLedgerTransaction({
        userId: a.userId,
        type: "EXPENSE",
        date: DATE,
        entries: [{ accountId: a.bank, amount: "-5000", categoryId: a.salaryCategory }],
      }),
    );
    expectLedgerRejection(err);
  });

  it("expense tanpa kategori ditolak", async () => {
    const err = await catchError(() =>
      createLedgerTransaction({ userId: a.userId, type: "EXPENSE", date: DATE, entries: [{ accountId: a.bank, amount: "-5000" }] }),
    );
    expectLedgerRejection(err);
  });

  it("expense dengan 2 entry ditolak", async () => {
    const err = await catchError(() =>
      createLedgerTransaction({
        userId: a.userId,
        type: "EXPENSE",
        date: DATE,
        entries: [
          { accountId: a.bank, amount: "-1", categoryId: a.foodCategory },
          { accountId: a.wallet, amount: "-1", categoryId: a.foodCategory },
        ],
      }),
    );
    expectLedgerRejection(err);
  });

  it("income dan expense yang benar lolos", async () => {
    await createLedgerTransaction({
      userId: a.userId,
      type: "EXPENSE",
      date: DATE,
      entries: [{ accountId: a.wallet, amount: "-35000", categoryId: a.foodCategory }],
    });
    await createLedgerTransaction({
      userId: a.userId,
      type: "INCOME",
      date: DATE,
      entries: [{ accountId: a.bank, amount: "5000000", categoryId: a.salaryCategory }],
    });
  });

  it("menghapus satu-satunya entry dari transaksi ditolak saat commit", async () => {
    const tx = await createLedgerTransaction({
      userId: a.userId,
      type: "EXPENSE",
      date: DATE,
      entries: [{ accountId: a.wallet, amount: "-1000", categoryId: a.foodCategory }],
    });
    const err = await catchError(() => db.transactionEntry.deleteMany({ where: { transactionId: tx.id } }));
    expect(toAppError(err).code).toBe("LEDGER_VIOLATION");
    expect(await db.transactionEntry.count({ where: { transactionId: tx.id } })).toBe(1);
  });

  it("menghapus header ikut menghapus entry (cascade) tanpa melanggar ledger", async () => {
    const tx = await createLedgerTransaction({
      userId: a.userId,
      type: "EXPENSE",
      date: DATE,
      entries: [{ accountId: a.wallet, amount: "-1000", categoryId: a.foodCategory }],
    });
    await db.transaction.delete({ where: { id: tx.id } });
    expect(await db.transactionEntry.count({ where: { transactionId: tx.id } })).toBe(0);
  });

  it("amount nol pada entry ditolak (CHECK) -> CONSTRAINT_VIOLATION", async () => {
    const err = await catchError(() =>
      createLedgerTransaction({
        userId: a.userId,
        type: "ADJUSTMENT",
        date: DATE,
        entries: [{ accountId: a.bank, amount: "0" }],
      }),
    );
    const app = toAppError(err);
    expect(app.code).toBe("CONSTRAINT_VIOLATION");
    expect(app.details).toEqual({ constraint: "transaction_entries_amount_nonzero_chk" });
  });
});

describe("pemetaan error ledger ke AppError", () => {
  it("header tanpa entry (query tunggal, PrismaClientKnownRequestError P2039) -> LEDGER_VIOLATION 422", async () => {
    const err = await catchError(() =>
      db.transaction.create({
        data: { userId: a.userId, type: "INCOME", transactionDate: new Date("2026-12-10T00:00:00Z"), description: "kosong2" },
      }),
    );
    const app = toAppError(err);
    expect(app.code).toBe("LEDGER_VIOLATION");
    expect(app.status).toBe(422);
    expect(app.message).toBe("Transaksi tidak seimbang atau tidak lengkap.");
    expect(app.details).toEqual({ reason: expect.stringContaining("tidak punya entry") });
  });

  // Regresi: pelanggaran trigger yang muncul saat COMMIT transaksi interaktif dilempar Prisma sebagai
  // DriverAdapterError mentah (bukan PrismaClientKnownRequestError) dan dulu terpetakan ke 500.
  it("pelanggaran ledger saat commit transaksi interaktif -> LEDGER_VIOLATION 422", async () => {
    const err = await catchError(() =>
      createLedgerTransaction({
        userId: a.userId,
        type: "TRANSFER",
        date: DATE,
        entries: [
          { accountId: a.bank, amount: "-100000" },
          { accountId: a.wallet, amount: "99000" },
        ],
      }),
    );
    const app = toAppError(err);
    expect(app.code).toBe("LEDGER_VIOLATION");
    expect(app.status).toBe(422);
  });
});

describe("tanggal header menurun ke entry", () => {
  it("update tanggal header memperbarui tanggal entry", async () => {
    const tx = await createLedgerTransaction({
      userId: a.userId,
      type: "EXPENSE",
      date: DATE,
      description: "Makan",
      entries: [{ accountId: a.wallet, amount: "-35000", categoryId: a.foodCategory }],
    });
    await db.transaction.update({ where: { id: tx.id }, data: { transactionDate: new Date("2026-12-11T00:00:00Z") } });
    const entry = await db.transactionEntry.findFirstOrThrow({ where: { transactionId: tx.id } });
    expect(fromDbDate(entry.transactionDate)).toBe("2026-12-11");
  });

  it("entry dengan tanggal berbeda dari header ditolak (FK komposit)", async () => {
    const err = await catchError(() =>
      db.$transaction(async (tx) => {
        const h = await tx.transaction.create({
          data: { userId: a.userId, type: "ADJUSTMENT", transactionDate: new Date("2026-12-10T00:00:00Z"), description: "x" },
        });
        await tx.transactionEntry.create({
          data: {
            transactionId: h.id,
            userId: a.userId,
            accountId: a.bank,
            amount: "1",
            transactionDate: new Date("2026-12-09T00:00:00Z"),
          },
        });
      }),
    );
    expect(toAppError(err).code).toBe("CONFLICT"); // P2003
  });
});

describe("isolasi antar user", () => {
  it("entry user A ke akun milik user B ditolak", async () => {
    const before = await countEntries(a.userId);
    const err = await catchError(() =>
      createLedgerTransaction({ userId: a.userId, type: "ADJUSTMENT", date: DATE, entries: [{ accountId: b.bank, amount: "1" }] }),
    );
    expect(toAppError(err).code).toBe("CONFLICT");
    expect(await countEntries(a.userId)).toBe(before);
  });

  it("entry user A dengan kategori milik user B ditolak", async () => {
    const err = await catchError(() =>
      createLedgerTransaction({
        userId: a.userId,
        type: "EXPENSE",
        date: DATE,
        entries: [{ accountId: a.bank, amount: "-1", categoryId: b.foodCategory }],
      }),
    );
    expect(toAppError(err).code).toBe("CONFLICT");
  });

  it("entry dengan user_id berbeda dari header ditolak", async () => {
    const err = await catchError(() =>
      createLedgerTransaction({
        userId: a.userId,
        type: "ADJUSTMENT",
        date: DATE,
        entries: [{ accountId: b.bank, amount: "1", userId: b.userId }],
      }),
    );
    expect(toAppError(err).code).toBe("CONFLICT");
  });
});

describe("investasi dan akun", () => {
  it("investasi USD di akun IDR ditolak", async () => {
    const err = await catchError(() =>
      db.investment.create({
        data: { userId: a.userId, accountId: a.bank, assetClass: "US_STOCK", name: "AAPL", symbol: "AAPL", currency: "USD", unit: "SHARE" },
      }),
    );
    expect(toAppError(err).code).toBe("CONFLICT");
  });

  it("investasi IDR di akun IDR lolos", async () => {
    const inv = await db.investment.create({
      data: { userId: a.userId, accountId: a.bank, assetClass: "ID_STOCK", name: "BBCA", symbol: "BBCA", unit: "SHARE" },
    });
    expect(inv.currency).toBe("IDR");
  });

  it("investasi user A di akun user B ditolak", async () => {
    const err = await catchError(() =>
      db.investment.create({
        data: { userId: a.userId, accountId: b.bank, assetClass: "ID_STOCK", name: "TLKM", symbol: "TLKM", unit: "SHARE" },
      }),
    );
    expect(toAppError(err).code).toBe("CONFLICT");
  });

  it("transaksi investasi BUY tanpa quantity ditolak (CHECK) -> CONSTRAINT_VIOLATION", async () => {
    const inv = await db.investment.findFirstOrThrow({ where: { userId: a.userId, symbol: "BBCA" } });
    const err = await catchError(() =>
      db.investmentTransaction.create({
        data: { investmentId: inv.id, userId: a.userId, type: "BUY", tradeDate: new Date("2026-12-01T00:00:00Z"), grossAmount: "100" },
      }),
    );
    const app = toAppError(err);
    expect(app.code).toBe("CONSTRAINT_VIOLATION");
    expect(app.details).toEqual({ constraint: "investment_transactions_chk" });
  });

  it("transaksi investasi BUY lengkap lolos", async () => {
    const inv = await db.investment.findFirstOrThrow({ where: { userId: a.userId, symbol: "BBCA" } });
    await db.investmentTransaction.create({
      data: {
        investmentId: inv.id,
        userId: a.userId,
        type: "BUY",
        tradeDate: new Date("2026-12-01T00:00:00Z"),
        quantity: "10",
        price: "9500",
        grossAmount: "95000",
      },
    });
  });

  it("kartu kredit likuid ditolak (CHECK)", async () => {
    const err = await catchError(() =>
      db.account.create({ data: { userId: a.userId, name: "CC2", type: "CREDIT_CARD", isLiability: true, isLiquid: true } }),
    );
    const app = toAppError(err);
    expect(app.code).toBe("CONSTRAINT_VIOLATION");
    expect(app.details).toEqual({ constraint: "accounts_liquid_not_liability_chk" });
  });

  it("kartu kredit tanpa is_liability ditolak (CHECK)", async () => {
    const err = await catchError(() => db.account.create({ data: { userId: a.userId, name: "CC1", type: "CREDIT_CARD" } }));
    const app = toAppError(err);
    expect(app.code).toBe("CONSTRAINT_VIOLATION");
    expect(app.details).toEqual({ constraint: "accounts_liability_chk" });
  });

  it("kartu kredit liabilitas non-likuid lolos", async () => {
    await db.account.create({
      data: { userId: a.userId, name: "CC-OK", type: "CREDIT_CARD", isLiability: true, isLiquid: false },
    });
  });

  it("kode mata uang bukan 3 huruf besar ditolak (CHECK)", async () => {
    const err = await catchError(() => db.account.create({ data: { userId: a.userId, name: "Bad", type: "BANK", currency: "idr" } }));
    expect(toAppError(err).code).toBe("CONSTRAINT_VIOLATION");
  });

  it("hapus akun yang punya entry ditolak (Restrict) -> CONFLICT", async () => {
    // a.wallet sudah punya entry dari test sebelumnya
    expect(await db.transactionEntry.count({ where: { accountId: a.wallet } })).toBeGreaterThan(0);
    const err = await catchError(() => db.account.delete({ where: { id: a.wallet } }));
    expect(toAppError(err).code).toBe("CONFLICT");
    expect(await db.account.count({ where: { id: a.wallet } })).toBe(1);
  });
});
