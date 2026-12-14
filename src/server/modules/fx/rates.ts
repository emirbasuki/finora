import "server-only";
import { compareDates, fromDbDate, type DateOnly } from "@/lib/dates";
import { money, type Money } from "@/lib/money";
import { db } from "@/server/db";

export type RateLookup = (currency: string, date: DateOnly) => Money | null;

/**
 * Kurs milik user: `currency → base` pada tanggal tertentu: kurs terakhir pada/sebelum tanggal itu.
 * Untuk tanggal sebelum kurs pertama tercatat, dipakai kurs paling awal (lebih baik daripada 0).
 * null = mata uang itu belum punya kurs sama sekali.
 */
export async function loadRates(userId: string, currencies: Iterable<string>, base: string): Promise<RateLookup> {
  const foreign = [...new Set(currencies)].filter((c) => c !== base);
  const rows =
    foreign.length === 0
      ? []
      : await db.fxRate.findMany({
          where: { userId, baseCurrency: { in: foreign }, quoteCurrency: base },
          orderBy: { asOfDate: "asc" },
          select: { baseCurrency: true, asOfDate: true, rate: true },
        });
  const byCurrency = new Map<string, { date: DateOnly; rate: Money }[]>();
  for (const r of rows) {
    const list = byCurrency.get(r.baseCurrency) ?? [];
    list.push({ date: fromDbDate(r.asOfDate), rate: money(r.rate.toString()) });
    byCurrency.set(r.baseCurrency, list);
  }
  return (currency, date) => {
    if (currency === base) return money(1);
    const list = byCurrency.get(currency);
    if (!list || list.length === 0) return null;
    let picked = list[0]!.rate;
    for (const item of list) {
      if (compareDates(item.date, date) <= 0) picked = item.rate;
      else break;
    }
    return picked;
  };
}
