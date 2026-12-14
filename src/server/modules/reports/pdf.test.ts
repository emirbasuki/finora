import { describe, expect, it } from "vitest";
import { METRIC_DEFINITIONS } from "@/server/modules/analytics/analytics.formulas";
import { pdfText } from "./pdf";

/** Simbol yang ada di font PDF (Noto Sans Latin) tetapi di luar ASCII/Latin-1, ditambah punctuation umum. */
const ALLOWED_BEYOND_LATIN1 = new Set(["−", "–", "—", "’", "‘", "“", "”", "…", "•"]);

describe("pdfText", () => {
  it("mengganti simbol yang tidak ada di font dengan padanan aman", () => {
    expect(pdfText("Σ pokok + Σ bunga")).toBe("Jumlah pokok + Jumlah bunga");
    expect(pdfText("Baik ≥ 20% · Perlu < 10% · ≤ 30%")).toBe("Baik >= 20% · Perlu < 10% · <= 30%");
    expect(pdfText("a → b ≈ c")).toBe("a -> b ~ c");
  });

  it("mempertahankan simbol yang tersedia: − ÷ ×", () => {
    expect(pdfText("(Pemasukan − Pengeluaran) ÷ Pemasukan × 100")).toBe("(Pemasukan − Pengeluaran) ÷ Pemasukan × 100");
  });

  it("semua rumus metrik aman setelah penggantian", () => {
    for (const def of Object.values(METRIC_DEFINITIONS)) {
      for (const text of [def.formula, def.thresholds ?? ""]) {
        for (const ch of pdfText(text)) {
          expect(ch.codePointAt(0)! <= 0xff || ALLOWED_BEYOND_LATIN1.has(ch), `"${ch}" di "${text}"`).toBe(true);
        }
      }
    }
  });
});
