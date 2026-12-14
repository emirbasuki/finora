import { describe, expect, it } from "vitest";
import type { DateOnly } from "@/lib/dates";
import { money } from "@/lib/money";
import { balancesAtPoints, trimLeadingEmpty } from "./net-worth.calculations";

const d = (v: string) => v as DateOnly;

describe("balancesAtPoints", () => {
  const rows = [
    { date: "2026-01-10", accountId: "a", amount: "1000" },
    { date: "2026-01-31", accountId: "a", amount: "-200" }, // tepat di titik: ikut dihitung
    { date: "2026-02-01", accountId: "a", amount: "50" },
    { date: "2026-02-15", accountId: "b", amount: "700.5" },
    { date: "2026-03-05", accountId: "b", amount: "-100" },
  ];

  it("kumulatif per akun, entry di tanggal titik dihitung, setelahnya tidak", () => {
    const r = balancesAtPoints(rows, [d("2026-01-31"), d("2026-02-28"), d("2026-03-31")]);
    expect(r.get(d("2026-01-31"))!.get("a")!.toFixed(4)).toBe("800.0000");
    expect(r.get(d("2026-01-31"))!.has("b")).toBe(false);
    expect(r.get(d("2026-02-28"))!.get("a")!.toFixed(4)).toBe("850.0000");
    expect(r.get(d("2026-02-28"))!.get("b")!.toFixed(4)).toBe("700.5000");
    expect(r.get(d("2026-03-31"))!.get("b")!.toFixed(4)).toBe("600.5000");
  });

  it("titik sebelum entry pertama kosong; urutan titik dan baris bebas; duplikat titik aman", () => {
    const shuffled = [...rows].reverse();
    const r = balancesAtPoints(shuffled, [d("2026-03-31"), d("2025-12-31"), d("2026-01-31"), d("2026-01-31")]);
    expect(r.get(d("2025-12-31"))!.size).toBe(0);
    expect(r.get(d("2026-01-31"))!.get("a")!.toFixed(4)).toBe("800.0000");
    expect(r.get(d("2026-03-31"))!.get("a")!.toFixed(4)).toBe("850.0000");
  });

  it("snapshot tiap titik independen (tidak ikut berubah oleh titik berikutnya)", () => {
    const r = balancesAtPoints(rows, [d("2026-01-31"), d("2026-03-31")]);
    expect(r.get(d("2026-01-31"))!.get("a")!.toFixed(4)).toBe("800.0000");
  });

  it("tanpa baris: semua titik kosong", () => {
    const r = balancesAtPoints([], [d("2026-01-31")]);
    expect(r.get(d("2026-01-31"))!.size).toBe(0);
  });
});

describe("trimLeadingEmpty", () => {
  const p = (assets: string, liabilities = "0") => ({ assets: money(assets), liabilities: money(liabilities) });
  it("membuang titik kosong di depan saja", () => {
    expect(trimLeadingEmpty([p("0"), p("0"), p("5"), p("0")])).toHaveLength(2);
    expect(trimLeadingEmpty([p("0"), p("0", "3")])).toHaveLength(1);
    expect(trimLeadingEmpty([p("0"), p("0")])).toEqual([]);
    expect(trimLeadingEmpty([p("0.00004")])).toEqual([]);
  });
});
