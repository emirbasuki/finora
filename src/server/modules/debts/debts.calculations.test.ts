import { describe, expect, it } from "vitest";
import { dateOnly as d } from "@/lib/dates";
import { money, ZERO } from "@/lib/money";
import {
  debtRemaining,
  flatSchedule,
  installmentStatus,
  remainingAsOf,
  suggestPaymentSplit,
} from "./debts.calculations";
import {
  createDebtSchema,
  debtPaymentSchema,
  debtStatusSchema,
  replaceInstallmentsSchema,
  updateDebtSchema,
  zInterestRate,
} from "./debts.schema";

const sum = (items: { amount: ReturnType<typeof money> }[]) => items.reduce((s, i) => s.plus(i.amount), ZERO);

describe("flatSchedule", () => {
  it("Σ cicilan = pokok + total bunga; bunga 12%/tahun, 12 bulan", () => {
    const items = flatSchedule({ principal: "12000000", interestRatePct: "12", count: 12, firstDueDate: d("2026-01-15"), currency: "IDR" });
    expect(items).toHaveLength(12);
    // pokok/12 = 1.000.000; bunga bulanan = 12.000.000 × 12% / 12 = 120.000
    expect(items[0]!.amount.toString()).toBe("1120000");
    expect(sum(items).toString()).toBe("13440000"); // 12.000.000 + 1.440.000
    expect(items.map((i) => i.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("cicilan terakhir menyerap selisih pembulatan (IDR tanpa desimal)", () => {
    const items = flatSchedule({ principal: "10000000", interestRatePct: "10", count: 3, firstDueDate: d("2026-01-31"), currency: "IDR" });
    // pokok/3 = 3.333.333,33 ; bunga bulanan = 83.333,33 → cicilan 3.416.667 (dibulatkan)
    expect(items[0]!.amount.toString()).toBe("3416667");
    expect(items[1]!.amount.toString()).toBe("3416667");
    // total = 10.000.000 + 250.000 = 10.250.000 → terakhir = 10.250.000 − 2 × 3.416.667
    expect(items[2]!.amount.toString()).toBe("3416666");
    expect(sum(items).toString()).toBe("10250000");
  });

  it("jadwal bulanan berjangkar ke tanggal pertama (31 Jan → 28 Feb → 31 Mar)", () => {
    const items = flatSchedule({ principal: "300", interestRatePct: null, count: 3, firstDueDate: d("2026-01-31"), currency: "IDR" });
    expect(items.map((i) => i.dueDate)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
  });

  it("bunga null atau 0 = pokok dibagi rata", () => {
    for (const rate of [null, "0"]) {
      const items = flatSchedule({ principal: "1200000", interestRatePct: rate, count: 4, firstDueDate: d("2026-02-01"), currency: "IDR" });
      expect(items.map((i) => i.amount.toString())).toEqual(["300000", "300000", "300000", "300000"]);
    }
  });

  it("mata uang 2 desimal membulatkan ke sen dan tetap menjumlah tepat", () => {
    const items = flatSchedule({ principal: "100", interestRatePct: "0", count: 3, firstDueDate: d("2026-01-01"), currency: "USD" });
    expect(items.map((i) => i.amount.toString())).toEqual(["33.33", "33.33", "33.34"]);
    expect(sum(items).toString()).toBe("100");
  });

  it("1 cicilan = pokok + bunga setahun/12", () => {
    const items = flatSchedule({ principal: "1000000", interestRatePct: "12", count: 1, firstDueDate: d("2026-01-01"), currency: "IDR" });
    expect(items).toHaveLength(1);
    expect(items[0]!.amount.toString()).toBe("1010000");
  });

  it("menolak jumlah cicilan tidak valid", () => {
    expect(() => flatSchedule({ principal: "1", interestRatePct: null, count: 0, firstDueDate: d("2026-01-01"), currency: "IDR" })).toThrow();
    expect(() => flatSchedule({ principal: "1", interestRatePct: null, count: 1.5, firstDueDate: d("2026-01-01"), currency: "IDR" })).toThrow();
  });
});

describe("installmentStatus", () => {
  const base = { amount: "1000", dueDate: d("2026-06-15") };
  it("lunas bila terbayar ≥ cicilan (walau terlambat)", () => {
    expect(installmentStatus({ ...base, paid: "1000", today: d("2026-07-01") })).toBe("PAID");
    expect(installmentStatus({ ...base, paid: "1200", today: d("2026-06-01") })).toBe("PAID");
  });
  it("pembayaran sebagian: DUE sebelum/pada jatuh tempo, OVERDUE sesudahnya", () => {
    expect(installmentStatus({ ...base, paid: "400", today: d("2026-06-10") })).toBe("DUE");
    expect(installmentStatus({ ...base, paid: "400", today: d("2026-06-16") })).toBe("OVERDUE");
  });
  it("jatuh tempo hari ini belum lunas = DUE (bukan terlambat)", () => {
    expect(installmentStatus({ ...base, paid: "0", today: d("2026-06-15") })).toBe("DUE");
  });
  it("lewat jatuh tempo tanpa pembayaran = OVERDUE", () => {
    expect(installmentStatus({ ...base, paid: "0", today: d("2026-06-16") })).toBe("OVERDUE");
  });
});

describe("debtRemaining & remainingAsOf", () => {
  it("sisa = pokok − Σ pokok dibayar, tidak negatif", () => {
    expect(debtRemaining("1000", ["300", "200"]).toString()).toBe("500");
    expect(debtRemaining("1000", ["1000"]).toString()).toBe("0");
    expect(debtRemaining("1000", ["1500"]).toString()).toBe("0");
  });

  const input = {
    principal: "1000",
    startDate: d("2026-03-01"),
    payments: [
      { date: d("2026-04-01"), principal: "300" },
      { date: d("2026-05-01"), principal: "200" },
    ],
  };
  it("sebelum startDate = 0", () => {
    expect(remainingAsOf({ ...input, asOf: d("2026-02-28") }).toString()).toBe("0");
  });
  it("pada startDate = pokok penuh; pembayaran dihitung sampai asOf (inklusif)", () => {
    expect(remainingAsOf({ ...input, asOf: d("2026-03-01") }).toString()).toBe("1000");
    expect(remainingAsOf({ ...input, asOf: d("2026-04-01") }).toString()).toBe("700");
    expect(remainingAsOf({ ...input, asOf: d("2026-12-31") }).toString()).toBe("500");
  });
});

describe("suggestPaymentSplit", () => {
  it("memisah cicilan menjadi bunga bulanan + pokok, dibatasi sisa", () => {
    const s = suggestPaymentSplit({ installmentAmount: "1120000", principal: "12000000", interestRatePct: "12", remaining: "12000000", currency: "IDR" });
    expect(s.interest.toString()).toBe("120000");
    expect(s.principal.toString()).toBe("1000000");
    const capped = suggestPaymentSplit({ installmentAmount: "1120000", principal: "12000000", interestRatePct: "12", remaining: "400000", currency: "IDR" });
    expect(capped.principal.toString()).toBe("400000");
  });
  it("tanpa bunga seluruh cicilan adalah pokok", () => {
    const s = suggestPaymentSplit({ installmentAmount: "500", principal: "1000", interestRatePct: null, remaining: "1000", currency: "IDR" });
    expect(s.interest.toString()).toBe("0");
    expect(s.principal.toString()).toBe("500");
  });
});

describe("skema Zod utang", () => {
  const base = { kind: "PAYABLE", counterparty: "KTA", principal: "1000000" };

  it("create minimal valid; bunga & mata uang opsional", () => {
    const v = createDebtSchema.parse(base);
    expect(v.interestRate).toBeNull();
    expect(v.schedule).toBeNull();
    expect(v.disbursementAccountId).toBeNull();
  });

  it("bunga: string desimal 0–100, maks 4 desimal", () => {
    expect(zInterestRate.parse("12.5").toString()).toBe("12.5");
    expect(zInterestRate.parse("0").toString()).toBe("0");
    expect(zInterestRate.parse("100").toString()).toBe("100");
    for (const bad of ["100.01", "-1", "12.12345", "abc", "1e2", ""]) {
      expect(zInterestRate.safeParse(bad).success, bad).toBe(false);
    }
    expect(createDebtSchema.safeParse({ ...base, interestRate: 12 }).success).toBe(false);
  });

  it("pokok harus string positif", () => {
    expect(createDebtSchema.safeParse({ ...base, principal: "0" }).success).toBe(false);
    expect(createDebtSchema.safeParse({ ...base, principal: 1000 }).success).toBe(false);
    expect(createDebtSchema.safeParse({ ...base, counterparty: "  " }).success).toBe(false);
  });

  it("jadwal FLAT dan MANUAL; batas 1–360; dueDate tidak sebelum startDate", () => {
    expect(createDebtSchema.safeParse({ ...base, schedule: { type: "FLAT", count: 12, firstDueDate: "2026-02-01" } }).success).toBe(true);
    expect(createDebtSchema.safeParse({ ...base, schedule: { type: "FLAT", count: 0, firstDueDate: "2026-02-01" } }).success).toBe(false);
    expect(createDebtSchema.safeParse({ ...base, schedule: { type: "FLAT", count: 361, firstDueDate: "2026-02-01" } }).success).toBe(false);
    expect(
      createDebtSchema.safeParse({ ...base, schedule: { type: "MANUAL", items: [{ dueDate: "2026-02-01", amount: "500" }] } }).success,
    ).toBe(true);
    expect(createDebtSchema.safeParse({ ...base, schedule: { type: "MANUAL", items: [] } }).success).toBe(false);
    expect(
      createDebtSchema.safeParse({ ...base, startDate: "2026-03-01", schedule: { type: "FLAT", count: 3, firstDueDate: "2026-02-01" } }).success,
    ).toBe(false);
    expect(
      createDebtSchema.safeParse({
        ...base,
        startDate: "2026-03-01",
        schedule: { type: "MANUAL", items: [{ dueDate: "2026-02-01", amount: "5" }] },
      }).success,
    ).toBe(false);
    expect(createDebtSchema.safeParse({ ...base, startDate: "2026-03-01", dueDate: "2026-02-01" }).success).toBe(false);
    expect(replaceInstallmentsSchema.safeParse({ type: "OTHER" }).success).toBe(false);
  });

  it("update parsial tidak boleh kosong", () => {
    expect(updateDebtSchema.safeParse({}).success).toBe(false);
    expect(updateDebtSchema.safeParse({ counterparty: "Bank" }).success).toBe(true);
    expect(updateDebtSchema.safeParse({ interestRate: null, dueDate: null }).success).toBe(true);
  });

  it("status hanya ACTIVE/WRITTEN_OFF", () => {
    expect(debtStatusSchema.safeParse({ status: "WRITTEN_OFF" }).success).toBe(true);
    expect(debtStatusSchema.safeParse({ status: "PAID" }).success).toBe(false);
  });

  it("pembayaran: total harus > 0, nominal tidak negatif, default 0", () => {
    const acc = "0b6f5c1e-4f64-4f0d-9d3b-5a1c7f2e9a10";
    const ok = debtPaymentSchema.parse({ accountId: acc, principalAmount: "1000" });
    expect(ok.interestAmount.toString()).toBe("0");
    expect(debtPaymentSchema.parse({ accountId: acc, interestAmount: "50" }).principalAmount.toString()).toBe("0");
    expect(debtPaymentSchema.safeParse({ accountId: acc }).success).toBe(false);
    expect(debtPaymentSchema.safeParse({ accountId: acc, principalAmount: "0", interestAmount: "0" }).success).toBe(false);
    expect(debtPaymentSchema.safeParse({ accountId: acc, principalAmount: "-5" }).success).toBe(false);
    expect(debtPaymentSchema.safeParse({ accountId: "bukan-uuid", principalAmount: "5" }).success).toBe(false);
  });
});
