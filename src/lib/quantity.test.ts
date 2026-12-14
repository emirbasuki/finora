import { describe, expect, it } from "vitest";
import { z } from "zod";
import { zDecimalField } from "./money-form";
import {
  decimalToInput,
  formatDecimal,
  formatQuantity,
  lotsToShares,
  parseDecimalInput,
  toPriceString,
  toQtyString,
  toRateString,
  toRatioString,
} from "./quantity";

describe("toXString", () => {
  it("skala tetap: qty 10, harga 8, kurs 10, rasio 6", () => {
    expect(toQtyString("0.00012345")).toBe("0.0001234500");
    expect(toQtyString(200)).toBe("200.0000000000");
    expect(toPriceString("9250")).toBe("9250.00000000");
    expect(toRateString("16250.5")).toBe("16250.5000000000");
    expect(toRatioString("0.123456789")).toBe("0.123457");
  });
  it("membulatkan half-up pada skala", () => {
    expect(toQtyString("0.00000000005")).toBe("0.0000000001");
    expect(toPriceString("1.123456785")).toBe("1.12345679");
  });
  it("tidak memakai notasi eksponen untuk nilai sangat kecil", () => {
    expect(toQtyString("0.0000000001")).toBe("0.0000000001");
  });
});

describe("parseDecimalInput", () => {
  it("format Indonesia: titik ribuan, koma desimal", () => {
    expect(parseDecimalInput("1.250,5", 10).toFixed()).toBe("1250.5");
    expect(parseDecimalInput("0,00012345", 10).toFixed()).toBe("0.00012345");
    expect(parseDecimalInput("12500", 8).toFixed()).toBe("12500");
    expect(parseDecimalInput("1.000.000", 4).toFixed()).toBe("1000000");
    expect(parseDecimalInput(",5", 4).toFixed()).toBe("0.5");
  });
  it("menolak format salah", () => {
    for (const bad of ["", "abc", "1.2", "1,2,3", "-5", "1e5", "12.34.567", "1.2345,5"]) {
      expect(() => parseDecimalInput(bad, 10), bad).toThrow(TypeError);
    }
  });
  it("batas desimal dan digit bulat", () => {
    expect(parseDecimalInput("1,1234567890", 10).toFixed()).toBe("1.123456789");
    expect(() => parseDecimalInput("1,12345678901", 10)).toThrow(RangeError);
    expect(() => parseDecimalInput("1,123456789", 8)).toThrow(RangeError);
    expect(() => parseDecimalInput("1".repeat(19), 10)).toThrow(RangeError);
    expect(parseDecimalInput("9".repeat(18), 10).toFixed()).toBe("9".repeat(18));
    expect(() => parseDecimalInput("1".repeat(17), 8, 16)).toThrow(RangeError);
  });
});

describe("decimalToInput & formatDecimal", () => {
  it("bolak-balik", () => {
    expect(decimalToInput("1250.5000000000")).toBe("1.250,5");
    expect(decimalToInput("200.0000000000")).toBe("200");
    expect(decimalToInput(null)).toBe("");
    expect(formatDecimal("0.0001234500")).toBe("0,00012345");
    expect(formatDecimal("1250000.5")).toBe("1.250.000,5");
  });
});

describe("formatQuantity", () => {
  it("saham Indonesia dalam lot bila kelipatan 100", () => {
    expect(formatQuantity("200", "ID_STOCK")).toBe("2 lot (200 lembar)");
    expect(formatQuantity("250", "ID_STOCK")).toBe("250 lembar");
    expect(formatQuantity("0", "ID_STOCK")).toBe("0 lembar");
  });
  it("kelas lain: angka saja, pecahan kecil tetap tampil", () => {
    expect(formatQuantity("0.00012345", "CRYPTO")).toBe("0,00012345");
    expect(formatQuantity("10.5", "MUTUAL_FUND")).toBe("10,5");
    expect(formatQuantity("1500", "US_STOCK")).toBe("1.500");
  });
  it("lot → lembar", () => {
    expect(lotsToShares("2.5").toFixed()).toBe("250");
  });
});

describe("zDecimalField", () => {
  const schema = (o: Parameters<typeof zDecimalField>[0]) => z.object({ v: zDecimalField(o) });
  it("menghasilkan string API dan menolak nol/format salah", () => {
    expect(schema({ maxDecimals: 10 }).parse({ v: "1.250,5" }).v).toBe("1250.5");
    expect(schema({ maxDecimals: 8, allowZero: true }).parse({ v: "0" }).v).toBe("0");
    expect(schema({ maxDecimals: 10 }).safeParse({ v: "0" }).success).toBe(false);
    expect(schema({ maxDecimals: 2 }).safeParse({ v: "1,234" }).success).toBe(false);
    expect(schema({ maxDecimals: 10 }).safeParse({ v: "" }).success).toBe(false);
    expect(schema({ maxDecimals: 10 }).safeParse({ v: "abc" }).success).toBe(false);
  });
});
