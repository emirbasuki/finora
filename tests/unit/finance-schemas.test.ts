import { describe, expect, it } from "vitest";
import { AppError } from "@/server/lib/errors";
import { parseIdParam } from "@/server/lib/api-handler";
import { zCurrency, zDateOnly, zMoney, zNonNegativeMoney, zPositiveMoney } from "@/server/lib/schemas";
import { createAccountSchema } from "@/server/modules/accounts/accounts.schema";
import { createCategorySchema } from "@/server/modules/categories/categories.schema";
import { createBalanceCheckSchema } from "@/server/modules/reconciliation/reconciliation.schema";
import { createTransactionSchema, listTransactionsQuery } from "@/server/modules/transactions/transactions.schema";

const UUID = "11111111-1111-4111-8111-111111111111";
const UUID2 = "22222222-2222-4222-8222-222222222222";

describe("skema uang", () => {
  it("menerima bilangan bulat dan hingga 4 desimal, tanda +/-, spasi tepi", () => {
    for (const v of ["0", "1", "12500", "12500.5", "0.0001", "-35000", "+5", " 7 ", "9999999999999999.9999"]) {
      expect(zMoney.safeParse(v).success, v).toBe(true);
    }
    expect(zMoney.parse("12500.50").toFixed(4)).toBe("12500.5000");
  });

  it("menolak eksponen, >4 desimal, pemisah ribuan, number, kosong, >16 digit", () => {
    for (const v of ["1e3", "1E-2", "1.00001", "1,000", "1.000,5", ".5", "5.", "", "abc", "Infinity", "NaN", "12345678901234567", "0x10"]) {
      expect(zMoney.safeParse(v).success, v).toBe(false);
    }
    expect(zMoney.safeParse(1000).success).toBe(false);
    expect(zMoney.safeParse(null).success).toBe(false);
  });

  it("positif/non-negatif", () => {
    expect(zPositiveMoney.safeParse("0").success).toBe(false);
    expect(zPositiveMoney.safeParse("-1").success).toBe(false);
    expect(zPositiveMoney.safeParse("0.0001").success).toBe(true);
    expect(zNonNegativeMoney.safeParse("0").success).toBe(true);
    expect(zNonNegativeMoney.safeParse("-0.0001").success).toBe(false);
  });
});

describe("skema tanggal & mata uang", () => {
  it("tanggal valid/invalid", () => {
    for (const v of ["2026-02-28", "2024-02-29", "1900-01-01", "9999-12-31"]) expect(zDateOnly.safeParse(v).success, v).toBe(true);
    for (const v of ["2026-02-29", "2026-02-30", "2026-13-01", "2026-1-1", "26-01-01", "2026/01/01", "", "1899-12-31", "2026-01-01T00:00:00Z"]) {
      expect(zDateOnly.safeParse(v).success, v).toBe(false);
    }
  });
  it("mata uang di-uppercase dan harus 3 huruf", () => {
    expect(zCurrency.parse(" usd ")).toBe("USD");
    for (const v of ["US", "USDD", "U1D", ""]) expect(zCurrency.safeParse(v).success, v).toBe(false);
  });
});

describe("skema transaksi", () => {
  const base = { accountId: UUID, categoryId: UUID2, amount: "100", date: "2026-02-01" };
  it("income/expense default isRefund=false; type kecil/tidak dikenal ditolak", () => {
    const r = createTransactionSchema.parse({ type: "EXPENSE", ...base });
    expect(r).toMatchObject({ type: "EXPENSE", isRefund: false });
    expect(createTransactionSchema.safeParse({ type: "expense", ...base }).success).toBe(false);
    expect(createTransactionSchema.safeParse({ type: "INVESTMENT", ...base }).success).toBe(false);
  });
  it("transfer: akun sama ditolak, fee opsional non-negatif", () => {
    const t = { type: "TRANSFER", fromAccountId: UUID, toAccountId: UUID2, amount: "5", date: "2026-02-01" };
    expect(createTransactionSchema.safeParse(t).success).toBe(true);
    expect(createTransactionSchema.safeParse({ ...t, toAccountId: UUID }).success).toBe(false);
    expect(createTransactionSchema.safeParse({ ...t, fee: "-1" }).success).toBe(false);
    expect(createTransactionSchema.safeParse({ ...t, fee: "0" }).success).toBe(true);
  });
  it("adjustment tidak boleh 0 tetapi boleh negatif", () => {
    const a = { type: "ADJUSTMENT", accountId: UUID, date: "2026-02-01" };
    expect(createTransactionSchema.safeParse({ ...a, amount: "0" }).success).toBe(false);
    expect(createTransactionSchema.safeParse({ ...a, amount: "-3" }).success).toBe(true);
  });
  it("teks opsional: string kosong/spasi jadi null; idempotencyKey divalidasi", () => {
    const r = createTransactionSchema.parse({ type: "EXPENSE", ...base, description: "   ", notes: "" });
    expect(r).toMatchObject({ description: null, notes: null });
    for (const k of ["short", "dengan spasi", "a".repeat(101)]) {
      expect(createTransactionSchema.safeParse({ type: "EXPENSE", ...base, idempotencyKey: k }).success, k).toBe(false);
    }
    // Awalan opening:/seed: dicadangkan untuk sistem (saldo awal & data seed).
    expect(createTransactionSchema.safeParse({ type: "EXPENSE", ...base, idempotencyKey: "seed:v2:2026-01-01:1" }).success).toBe(false);
    expect(createTransactionSchema.safeParse({ type: "EXPENSE", ...base, idempotencyKey: "OPENING:abcdef12" }).success).toBe(false);
    expect(createTransactionSchema.safeParse({ type: "EXPENSE", ...base, idempotencyKey: "shortcut:2026-01-01:1" }).success).toBe(true);
  });
});

describe("skema query daftar transaksi", () => {
  it("default", () => {
    expect(listTransactionsQuery.parse({})).toMatchObject({ sort: "date_desc", page: 1, pageSize: 25, deleted: false });
  });
  it("type dipisah koma, dinormalkan ke huruf besar", () => {
    expect(listTransactionsQuery.parse({ type: "income, expense" }).type).toEqual(["INCOME", "EXPENSE"]);
    expect(listTransactionsQuery.safeParse({ type: "INCOME,FOO" }).success).toBe(false);
  });
  it("batas page/pageSize, rentang tanggal & nominal", () => {
    for (const q of [{ page: "0" }, { pageSize: "101" }, { pageSize: "0" }, { sort: "x" }, { from: "2026-03-01", to: "2026-02-01" }, { minAmount: "10", maxAmount: "5" }, { minAmount: "-1" }, { deleted: "yes" }, { accountId: "x" }]) {
      expect(listTransactionsQuery.safeParse(q).success, JSON.stringify(q)).toBe(false);
    }
    expect(listTransactionsQuery.safeParse({ from: "2026-02-01", to: "2026-02-01", minAmount: "5", maxAmount: "5" }).success).toBe(true);
  });
});

describe("skema akun, kategori, cek saldo", () => {
  it("akun: default, validasi nama/tipe/mata uang", () => {
    expect(createAccountSchema.parse({ name: " BCA ", type: "BANK" })).toMatchObject({ name: "BCA", currency: "IDR", includeInNetWorth: true });
    expect(createAccountSchema.safeParse({ name: "", type: "BANK" }).success).toBe(false);
    expect(createAccountSchema.safeParse({ name: "x", type: "CRYPTO" }).success).toBe(false);
    expect(createAccountSchema.safeParse({ name: "x", type: "BANK", openingBalance: "1e3" }).success).toBe(false);
  });
  it("kategori: kind hanya INCOME/EXPENSE, parentId uuid", () => {
    expect(createCategorySchema.safeParse({ name: "a", kind: "TRANSFER" }).success).toBe(false);
    expect(createCategorySchema.safeParse({ name: "a", kind: "EXPENSE", parentId: "x" }).success).toBe(false);
    expect(createCategorySchema.safeParse({ name: "a", kind: "EXPENSE", parentId: null }).success).toBe(true);
  });
  it("cek saldo: actualBalance bertanda, adjust default false", () => {
    const r = createBalanceCheckSchema.parse({ accountId: UUID, actualBalance: "-1000" });
    expect(r.adjust).toBe(false);
    expect(createBalanceCheckSchema.safeParse({ accountId: UUID }).success).toBe(false);
  });
});

describe("parseIdParam", () => {
  it("UUID valid lolos; selainnya NOT_FOUND 404", () => {
    expect(parseIdParam(UUID, "X")).toBe(UUID);
    for (const v of ["123", "", "../etc", undefined, [UUID]] as (string | string[] | undefined)[]) {
      try {
        parseIdParam(v, "Akun");
        throw new Error("harus melempar");
      } catch (e) {
        expect(e).toBeInstanceOf(AppError);
        expect(e).toMatchObject({ status: 404, code: "NOT_FOUND" });
      }
    }
  });
});
