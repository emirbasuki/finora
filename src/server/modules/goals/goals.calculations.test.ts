import { describe, expect, it } from "vitest";
import { dateOnly as d } from "@/lib/dates";
import { money } from "@/lib/money";
import { goalProgress, type GoalProgressInput } from "./goals.calculations";
import { contributionSchema, createGoalSchema, updateGoalSchema } from "./goals.schema";

const TODAY = d("2026-06-15");
const input = (over: Partial<GoalProgressInput> & { amounts?: [string, string][] }): GoalProgressInput => ({
  targetAmount: money("12000000"),
  deadline: null,
  today: TODAY,
  contributions: (over.amounts ?? []).map(([date, amount]) => ({ date: d(date), amount: money(amount) })),
  ...over,
});

describe("goalProgress", () => {
  it("tanpa deadline: monthsLeft/requiredPerMonth null, onTrack null", () => {
    const p = goalProgress(input({ amounts: [["2026-06-01", "1000000"]] }));
    expect(p.collected.toString()).toBe("1000000");
    expect(p.shortfall.toString()).toBe("11000000");
    expect(p.monthsLeft).toBeNull();
    expect(p.requiredPerMonth).toBeNull();
    expect(p.onTrack).toBeNull();
  });

  it("deadline di depan: kebutuhan per bulan = kekurangan / bulan tersisa (dibulatkan ke atas)", () => {
    const p = goalProgress(input({ deadline: d("2026-12-15"), amounts: [["2026-06-01", "6000000"]] }));
    expect(p.monthsLeft).toBe(6);
    expect(p.requiredPerMonth!.toString()).toBe("1000000");
  });

  it("deadline lewat dan belum tercapai: 1 bulan, seluruh kekurangan; di luar jalur", () => {
    const p = goalProgress(input({ deadline: d("2026-05-01"), amounts: [["2026-06-01", "2000000"]] }));
    expect(p.monthsLeft).toBe(1);
    expect(p.requiredPerMonth!.toString()).toBe("10000000");
    expect(p.onTrack).toBe(false);
  });

  it("target tercapai: kekurangan 0, tanpa estimasi, onTrack true", () => {
    const p = goalProgress(input({ deadline: d("2026-12-01"), amounts: [["2026-06-01", "12000000"], ["2026-06-02", "500000"]] }));
    expect(p.shortfall.toString()).toBe("0");
    expect(p.ratio.gt(1)).toBe(true);
    expect(p.estimatedDate).toBeNull();
    expect(p.onTrack).toBe(true);
  });

  it("estimasi dari rata-rata 3 bulan terakhir", () => {
    // 3.000.000 dalam 3 bulan terakhir → 1.000.000/bulan; kurang 9.000.000 → 9 bulan.
    const p = goalProgress(input({ amounts: [["2026-04-10", "1000000"], ["2026-05-10", "1000000"], ["2026-06-10", "1000000"]] }));
    expect(p.avg3m.toString()).toBe("1000000");
    expect(p.estimatedDate).toBe("2027-03-15");
  });

  it("jendela (today−3 bulan, today]: batas bawah tidak dihitung, masa depan tidak dihitung", () => {
    const p = goalProgress(input({ amounts: [["2026-03-15", "9000000"], ["2026-06-16", "9000000"], ["2026-06-15", "300000"]] }));
    expect(p.avg3m.toString()).toBe("100000");
  });

  it("rata-rata ≤ 0: tanpa estimasi dan onTrack false bila ada deadline", () => {
    const p = goalProgress(input({ deadline: d("2026-12-15"), amounts: [["2026-02-01", "5000000"]] }));
    expect(p.avg3m.toString()).toBe("0");
    expect(p.estimatedDate).toBeNull();
    expect(p.onTrack).toBe(false);
  });

  it("penarikan menurunkan rata-rata (bisa jadi ≤ 0)", () => {
    const deposit = goalProgress(input({ amounts: [["2026-06-01", "3000000"]] }));
    const after = goalProgress(input({ amounts: [["2026-06-01", "3000000"], ["2026-06-05", "-1500000"]] }));
    expect(after.avg3m.lt(deposit.avg3m)).toBe(true);
    expect(after.avg3m.toString()).toBe("500000");
    const net = goalProgress(input({ amounts: [["2026-06-01", "1000000"], ["2026-06-05", "-1000000"]] }));
    expect(net.estimatedDate).toBeNull();
  });

  it("estimasi lebih dari 100 tahun dianggap tidak ada", () => {
    const p = goalProgress(input({ targetAmount: money("1000000000"), amounts: [["2026-06-10", "3000"]] }));
    expect(p.estimatedDate).toBeNull();
  });
});

describe("skema goal", () => {
  const acct = "11111111-1111-4111-8111-111111111111";

  it("createGoalSchema: nama & target wajib, target > 0", () => {
    expect(createGoalSchema.safeParse({ name: "Liburan", targetAmount: "1000" }).success).toBe(true);
    expect(createGoalSchema.safeParse({ name: " ", targetAmount: "1000" }).success).toBe(false);
    expect(createGoalSchema.safeParse({ name: "X", targetAmount: "0" }).success).toBe(false);
    expect(createGoalSchema.safeParse({ name: "X", targetAmount: "1000", deadline: "31-12-2026" }).success).toBe(false);
  });

  it("updateGoalSchema: tidak boleh kosong; status hanya ACTIVE/CANCELLED", () => {
    expect(updateGoalSchema.safeParse({}).success).toBe(false);
    expect(updateGoalSchema.safeParse({ status: "CANCELLED" }).success).toBe(true);
    expect(updateGoalSchema.safeParse({ status: "ACHIEVED" }).success).toBe(false);
    expect(updateGoalSchema.safeParse({ deadline: null }).success).toBe(true);
  });

  it("contributionSchema: arah wajib, nominal > 0, withTransfer wajib akun lawan", () => {
    expect(contributionSchema.safeParse({ direction: "DEPOSIT", amount: "100" }).success).toBe(true);
    expect(contributionSchema.safeParse({ direction: "BAYAR", amount: "100" }).success).toBe(false);
    expect(contributionSchema.safeParse({ direction: "DEPOSIT", amount: "0" }).success).toBe(false);
    expect(contributionSchema.safeParse({ direction: "DEPOSIT", amount: "100", withTransfer: true }).success).toBe(false);
    expect(
      contributionSchema.safeParse({ direction: "WITHDRAWAL", amount: "100", withTransfer: true, counterAccountId: acct }).success,
    ).toBe(true);
  });
});
