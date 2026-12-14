import { describe, expect, it } from "vitest";
import { zFxRate, zPrice, zQuantity, zSplitRatio } from "@/server/lib/schemas";
import { upsertFxRateSchema } from "@/server/modules/fx/fx.schema";
import {
  createInvestmentSchema,
  investmentTxSchema,
  portfolioQuery,
  priceSchema,
  updateInvestmentSchema,
} from "@/server/modules/investments/investments.schema";

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => schema.safeParse(v).success;

describe("batas digit angka investasi", () => {
  it("kuantitas: > 0, maks 18 digit bulat dan 10 desimal, string saja", () => {
    expect(ok(zQuantity, "1")).toBe(true);
    expect(ok(zQuantity, "0.0000000001")).toBe(true);
    expect(ok(zQuantity, `${"9".repeat(18)}.9999999999`)).toBe(true);
    expect(ok(zQuantity, "0")).toBe(false);
    expect(ok(zQuantity, "0.00000000000")).toBe(false); // 11 desimal
    expect(ok(zQuantity, "9".repeat(19))).toBe(false);
    expect(ok(zQuantity, "-1")).toBe(false);
    expect(ok(zQuantity, "1e5")).toBe(false);
    expect(ok(zQuantity, "1,5")).toBe(false);
    expect(ok(zQuantity, 1)).toBe(false);
  });
  it("harga: ≥ 0, maks 16 digit bulat dan 8 desimal", () => {
    expect(ok(zPrice, "0")).toBe(true);
    expect(ok(zPrice, `${"9".repeat(16)}.99999999`)).toBe(true);
    expect(ok(zPrice, "0.123456789")).toBe(false);
    expect(ok(zPrice, "9".repeat(17))).toBe(false);
    expect(ok(zPrice, "-0.1")).toBe(false);
  });
  it("kurs: > 0, maks 14 digit bulat dan 10 desimal", () => {
    expect(ok(zFxRate, "16250.5")).toBe(true);
    expect(ok(zFxRate, "0.0000000001")).toBe(true);
    expect(ok(zFxRate, "0")).toBe(false);
    expect(ok(zFxRate, "9".repeat(15))).toBe(false);
    expect(ok(zFxRate, "1.12345678901")).toBe(false);
  });
  it("rasio split: > 0, maks 10 digit bulat dan 8 desimal", () => {
    expect(ok(zSplitRatio, "5")).toBe(true);
    expect(ok(zSplitRatio, "0.2")).toBe(true);
    expect(ok(zSplitRatio, "0.00000001")).toBe(true);
    expect(ok(zSplitRatio, "0")).toBe(false);
    expect(ok(zSplitRatio, "1".repeat(11))).toBe(false);
    expect(ok(zSplitRatio, "0.123456789")).toBe(false);
  });
  it("hasil parse berupa Decimal tepat", () => {
    expect(zQuantity.parse("0.00012345").toFixed()).toBe("0.00012345");
    expect(zPrice.parse(" 9250.5 ").toFixed()).toBe("9250.5");
  });
});

describe("investmentTxSchema", () => {
  it("BUY: fee/pajak default 0, withCashFlow default true", () => {
    const r = investmentTxSchema.parse({ type: "BUY", date: "2026-01-05", quantity: "10", price: "100" });
    expect(r).toMatchObject({ type: "BUY", withCashFlow: true });
    if (r.type === "BUY") {
      expect(r.fee.toString()).toBe("0");
      expect(r.tax.toString()).toBe("0");
    }
    expect(investmentTxSchema.parse({ type: "BUY", date: "2026-01-05", quantity: "10", price: "100", withCashFlow: false })).toMatchObject({ withCashFlow: false });
  });
  it("jenis yang ditunda atau tidak dikenal ditolak dengan pesan jelas", () => {
    for (const type of ["INTEREST", "FEE", "bonus"]) {
      const r = investmentTxSchema.safeParse({ type, date: "2026-01-05", grossAmount: "100", fee: "10" });
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.issues[0]!.message).toContain("BUY, SELL, DIVIDEND, atau SPLIT");
    }
  });
  it("kolom wajib per tipe", () => {
    expect(ok(investmentTxSchema, { type: "SELL", date: "2026-01-05", quantity: "1" })).toBe(false); // tanpa harga
    expect(ok(investmentTxSchema, { type: "DIVIDEND", date: "2026-01-05", grossAmount: "0" })).toBe(false);
    expect(ok(investmentTxSchema, { type: "DIVIDEND", date: "2026-01-05", grossAmount: "100", tax: "10" })).toBe(true);
    expect(ok(investmentTxSchema, { type: "SPLIT", date: "2026-01-05", ratio: "0.2" })).toBe(true);
    expect(ok(investmentTxSchema, { type: "SPLIT", date: "2026-13-05", ratio: "2" })).toBe(false);
  });
});

describe("skema aset, harga, kurs", () => {
  it("simbol di-uppercase, kosong jadi null; satuan opsional", () => {
    const r = createInvestmentSchema.parse({ accountId: "0b1f2e3a-1111-4222-8333-444455556666", assetClass: "ID_STOCK", symbol: " bbca ", name: "BCA" });
    expect(r).toMatchObject({ symbol: "BBCA", unit: null, notes: null });
    expect(createInvestmentSchema.parse({ accountId: "0b1f2e3a-1111-4222-8333-444455556666", assetClass: "GOLD", symbol: "  ", name: "Emas" }).symbol).toBeNull();
  });
  it("update parsial: tanpa perubahan ditolak; field yang tidak dikirim tidak ikut", () => {
    expect(ok(updateInvestmentSchema, {})).toBe(false);
    expect(updateInvestmentSchema.parse({ name: "Baru" })).toEqual({ name: "Baru" });
  });
  it("harga, kurs, dan query portofolio", () => {
    expect(ok(priceSchema, { date: "2026-01-31", price: "0" })).toBe(true);
    expect(ok(priceSchema, { date: "2026-01-31", price: "-1" })).toBe(false);
    expect(upsertFxRateSchema.parse({ currency: "usd", date: "2026-01-01", rate: "16000" }).currency).toBe("USD");
    expect(ok(upsertFxRateSchema, { currency: "US", date: "2026-01-01", rate: "1" })).toBe(false);
    expect(portfolioQuery.parse({})).toEqual({ includeArchived: false });
    expect(portfolioQuery.parse({ asOf: "2026-02-01", includeArchived: "true" })).toEqual({ asOf: "2026-02-01", includeArchived: true });
    expect(ok(portfolioQuery, { asOf: "kemarin" })).toBe(false);
  });
});
