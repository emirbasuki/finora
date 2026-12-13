import { z } from "zod";
import { parseMoneyInput } from "@/lib/money";

/**
 * Field nominal di form: pengguna mengetik format Indonesia ("1.250.000" atau "35000,5"),
 * hasilnya string API ("1250000.5"). Kosong ditolak kecuali `optional`.
 */
export function zMoneyField(opts: { allowNegative?: boolean; allowZero?: boolean; optional?: boolean } = {}) {
  return z.string().transform((value, ctx) => {
    const trimmed = value.trim();
    if (!trimmed) {
      if (opts.optional) return null;
      ctx.addIssue({ code: "custom", message: "Nominal wajib diisi" });
      return z.NEVER;
    }
    try {
      const m = parseMoneyInput(trimmed);
      if (!opts.allowNegative && m.isNegative() && !m.isZero()) {
        ctx.addIssue({ code: "custom", message: "Nominal tidak boleh negatif" });
        return z.NEVER;
      }
      if (!opts.allowZero && m.isZero()) {
        ctx.addIssue({ code: "custom", message: "Nominal harus lebih dari 0" });
        return z.NEVER;
      }
      return m.toFixed();
    } catch {
      ctx.addIssue({ code: "custom", message: 'Nominal tidak valid. Contoh: 35.000 atau 35000' });
      return z.NEVER;
    }
  });
}

/** Nilai API ("-1250000.0000") → teks untuk diedit di form ("-1.250.000"). */
export function moneyToInput(value: string | null | undefined): string {
  if (!value) return "";
  const [intPart = "0", frac = ""] = value.split(".");
  const sign = intPart.startsWith("-") ? "-" : "";
  const digits = intPart.replace("-", "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const decimals = frac.replace(/0+$/, "");
  return `${sign}${digits}${decimals ? `,${decimals}` : ""}`;
}
