import { describe, expect, it } from "vitest";
import {
  Decimal,
  formatMoney,
  formatPercent,
  money,
  parseApiMoney,
  parseMoneyInput,
  roundToStorage,
  safeRatio,
  sumMoney,
  toApiString,
} from "./money";

/** Intl id-ID memakai spasi tak-putus; samakan menjadi spasi biasa agar perbandingan stabil. */
const norm = (s: string) => s.replace(/[  ]/g, " ");

describe("money()", () => {
  it("menerima bilangan bulat aman, bigint, string, dan Decimal", () => {
    expect(money(1250000).toFixed()).toBe("1250000");
    expect(money(-5).toFixed()).toBe("-5");
    expect(money(123456789012345678n).toFixed()).toBe("123456789012345678");
    expect(money("1250000.5").toFixed()).toBe("1250000.5");
    expect(money(" 42 ").toFixed()).toBe("42");
    const d = new Decimal("9.99");
    expect(money(d)).toBe(d);
  });

  it("menerima objek mirip Decimal (mis. Prisma.Decimal)", () => {
    expect(money({ toString: () => "12.34" }).toFixed()).toBe("12.34");
  });

  it("menolak number pecahan, NaN, Infinity, dan integer tidak aman", () => {
    expect(() => money(0.1)).toThrow(TypeError);
    expect(() => money(1.5)).toThrow(TypeError);
    expect(() => money(Number.NaN)).toThrow(TypeError);
    expect(() => money(Number.POSITIVE_INFINITY)).toThrow(TypeError);
    expect(() => money(Number.MAX_SAFE_INTEGER + 1)).toThrow(TypeError);
  });

  it("menerima notasi eksponen dari Prisma Decimal", () => {
    expect(money("1e-8").toFixed()).toBe("0.00000001");
    expect(money("1.5E+3").toFixed()).toBe("1500");
    expect(money("-2e2").toFixed()).toBe("-200");
  });

  it("menolak string sampah", () => {
    for (const bad of ["", "   ", "abc", "1,5", "1.2.3", "Rp 100", "NaN", "Infinity", "0x10", "1e", "--1", "1 000"]) {
      expect(() => money(bad), JSON.stringify(bad)).toThrow(TypeError);
    }
  });

  it("0.1 + 0.2 tepat 0.3 (tidak ada float)", () => {
    expect(money("0.1").plus("0.2").equals("0.3")).toBe(true);
  });
});

describe("sumMoney()", () => {
  it("menjumlahkan campuran tipe tanpa kehilangan presisi", () => {
    expect(sumMoney(["0.1", "0.2", 3, 4n]).toFixed()).toBe("7.3");
  });
  it("kosong = 0", () => {
    expect(sumMoney([]).toFixed()).toBe("0");
  });
});

describe("parseMoneyInput()", () => {
  it.each([
    ["Rp 1.250.000", "1250000"],
    ["rp1.250.000", "1250000"],
    ["1.250.000,50", "1250000.5"],
    ["-35.000", "-35000"],
    ["+35.000", "35000"],
    ["12500", "12500"],
    ["0,5", "0.5"],
    [",5", "0.5"],
    ["  Rp  999 ", "999"],
    ["Rp -1.000,25", "-1000.25"],
  ])("menerima %j -> %s", (input, expected) => {
    expect(parseMoneyInput(input).toFixed()).toBe(expected);
  });

  it.each(["1.25.000", "abc", "", "1,2,3", "Rp", "-", ",", "1.2345.000", ".500", "12.34", "1.000.00", "1e5"])(
    "menolak %j",
    (input) => {
      expect(() => parseMoneyInput(input)).toThrow(TypeError);
    },
  );
});

describe("formatMoney()", () => {
  it("IDR tanpa desimal dengan pemisah ribuan titik", () => {
    expect(norm(formatMoney("1250000"))).toBe("Rp 1.250.000");
    expect(norm(formatMoney(0))).toBe("Rp 0");
  });

  it("memakai spasi tak-putus antara Rp dan angka (perilaku Intl)", () => {
    expect(formatMoney("1000")).toMatch(/^Rp\s1\.000$/);
  });

  it("pembulatan half-up", () => {
    expect(norm(formatMoney("0.5"))).toBe("Rp 1");
    expect(norm(formatMoney("1.5"))).toBe("Rp 2");
    expect(norm(formatMoney("2.5"))).toBe("Rp 3"); // bukan banker's rounding
    expect(norm(formatMoney("1.4999"))).toBe("Rp 1");
    expect(norm(formatMoney("-0.5"))).toBe("-Rp 1");
  });

  it("nilai negatif kecil yang dibulatkan ke nol tidak menjadi -Rp 0", () => {
    expect(norm(formatMoney("-0.4"))).toBe("Rp 0");
    expect(norm(formatMoney("-0.0001"))).toBe("Rp 0");
  });

  it("negatif biasa", () => {
    expect(norm(formatMoney("-35000"))).toBe("-Rp 35.000");
  });

  it("USD memakai 2 desimal, dengan pembulatan half-up", () => {
    expect(norm(formatMoney("1234.5", { currency: "USD" }))).toBe("US$1.234,50");
    expect(norm(formatMoney("0.005", { currency: "USD" }))).toBe("US$0,01");
    expect(norm(formatMoney("0.004", { currency: "USD" }))).toBe("US$0,00");
  });

  it("opsi symbol=false dan decimals", () => {
    expect(formatMoney("1250000", { symbol: false })).toBe("1.250.000");
    expect(formatMoney("1250.5", { symbol: false, decimals: 2 })).toBe("1.250,50");
  });

  it("locale en-US", () => {
    expect(formatMoney("1250000.5", { currency: "USD", locale: "en-US" })).toBe("$1,250,000.50");
  });

  it("nilai sangat besar tidak kehilangan presisi", () => {
    expect(formatMoney("123456789012345.6789", { currency: "USD", symbol: false })).toBe("123.456.789.012.345,68");
    expect(formatMoney("123456789012345.6789", { symbol: false, decimals: 4 })).toBe("123.456.789.012.345,6789");
    // 2^53 + 1 tidak bisa direpresentasikan float; harus tetap tepat.
    expect(formatMoney("9007199254740993", { symbol: false })).toBe("9.007.199.254.740.993");
  });

  it("menerima Decimal dan bigint", () => {
    expect(formatMoney(new Decimal("1000"), { symbol: false })).toBe("1.000");
    expect(formatMoney(1000n, { symbol: false })).toBe("1.000");
  });
});

describe("toApiString() / roundToStorage()", () => {
  it("selalu 4 desimal", () => {
    expect(toApiString("1250000")).toBe("1250000.0000");
    expect(toApiString("1250000.5")).toBe("1250000.5000");
    expect(toApiString(0)).toBe("0.0000");
    expect(toApiString("-3")).toBe("-3.0000");
  });
  it("membulatkan half-up ke 4 desimal", () => {
    expect(toApiString("0.00005")).toBe("0.0001");
    expect(toApiString("0.00004")).toBe("0.0000");
    expect(toApiString("1").constructor).toBe(String);
  });
  it("tidak memakai notasi eksponen", () => {
    expect(toApiString("1e-8")).toBe("0.0000");
    expect(toApiString("1e17")).toBe("100000000000000000.0000");
  });
  it("roundToStorage mengembalikan Money", () => {
    expect(roundToStorage("1").dividedBy(3).toFixed()).not.toBe("0.3333");
    expect(roundToStorage(money(1).dividedBy(3)).toFixed()).toBe("0.3333");
    expect(roundToStorage(money(2).dividedBy(3)).toFixed()).toBe("0.6667");
  });
});

describe("safeRatio()", () => {
  it("null bila pembagi nol", () => {
    expect(safeRatio(100, 0)).toBeNull();
    expect(safeRatio("100", "0.0000")).toBeNull();
    expect(safeRatio(0, 0)).toBeNull();
  });
  it("hasil pembagian bila pembagi bukan nol", () => {
    expect(safeRatio(1, 4)?.toFixed()).toBe("0.25");
    expect(safeRatio(-1, 4)?.toFixed()).toBe("-0.25");
    expect(safeRatio(0, 5)?.toFixed()).toBe("0");
  });
});

describe("formatPercent()", () => {
  it("null -> en dash", () => {
    expect(formatPercent(null)).toBe("–");
  });
  it("rasio ke persen dengan koma desimal id-ID", () => {
    expect(formatPercent("0.8125")).toBe("81,3%");
    expect(formatPercent("0.8124")).toBe("81,2%");
    expect(formatPercent(0)).toBe("0,0%");
    expect(formatPercent("-0.05")).toBe("-5,0%");
    expect(formatPercent(1, 0)).toBe("100%");
  });
  it("jumlah desimal kustom dan locale", () => {
    expect(formatPercent("0.12345", 2)).toBe("12,35%");
    expect(formatPercent("0.8125", 1, "en-US")).toBe("81.3%");
  });
});

describe("batas aman (regresi DoS notasi eksponen)", () => {
  it("menolak eksponen raksasa dengan cepat, tanpa membangun string besar", () => {
    const started = Date.now();
    expect(() => money("1e+1000000000")).toThrow(RangeError);
    expect(() => money("1e400")).toThrow(RangeError);
    expect(() => money("-1e18")).toThrow(RangeError);
    expect(() => money(10n ** 30n)).toThrow(RangeError);
    expect(Date.now() - started).toBeLessThan(500);
  });
  it("menolak terlalu banyak desimal dan string sangat panjang", () => {
    expect(() => money("1e-25")).toThrow(RangeError);
    expect(() => money("1".repeat(101))).toThrow(TypeError);
  });
  it("tetap menerima eksponen kecil dari Prisma.Decimal dan nilai besar yang wajar", () => {
    expect(money("1e-8").toFixed()).toBe("0.00000001");
    expect(money("9999999999999999.9999").toFixed()).toBe("9999999999999999.9999");
  });
});

describe("parseApiMoney()", () => {
  it("menerima desimal polos sesuai NUMERIC(20,4)", () => {
    expect(parseApiMoney("12500").toFixed()).toBe("12500");
    expect(parseApiMoney("-35000.5").toFixed()).toBe("-35000.5");
    expect(parseApiMoney(" 0.0001 ").toFixed()).toBe("0.0001");
    expect(parseApiMoney("9999999999999999.9999").toFixed()).toBe("9999999999999999.9999");
  });
  it.each(["1e5", "1.250.000", "1,5", "0.12345", "12345678901234567", "", "abc", "+-1", "."])("menolak %j", (input) => {
    expect(() => parseApiMoney(input)).toThrow(TypeError);
  });
});

describe("parseMoneyInput() tambahan", () => {
  it("menerima minus Unicode (U+2212)", () => {
    expect(parseMoneyInput("\u221235.000").toFixed()).toBe("-35000");
  });
  it("menolak lebih dari 4 desimal dan lebih dari 16 digit bulat", () => {
    expect(() => parseMoneyInput("1,23456")).toThrow();
    expect(() => parseMoneyInput("12345678901234567")).toThrow(RangeError);
  });
});
