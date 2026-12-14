import "server-only";
import { compareDates, toDbDate, type DateOnly } from "@/lib/dates";
import { db } from "@/server/db";
import { getDebtBalances } from "@/server/modules/debts/debts.service";
import { loadRates, type RateLookup } from "@/server/modules/fx/rates";
import { balancesAtPoints, computeWealth, type WealthAccount, type WealthSnapshot } from "./net-worth.calculations";
import { getPortfolioValues } from "@/server/modules/investments/investments.service";

/**
 * Satu-satunya sumber hitung kekayaan (aset, liabilitas, net worth) untuk dashboard dan analitik,
 * sehingga angka keduanya identik. Tidak ada angka yang disimpan: semua dari ledger, utang, dan portofolio.
 */

export type WealthContext = {
  baseCurrency: string;
  /** Target dana darurat (bulan) dari profil. */
  emergencyFundTargetMonths: number;
  /** Akun yang ikut kekayaan bersih (termasuk yang diarsipkan: saldo masa lalunya tetap bagian kekayaan). */
  accounts: WealthAccount[];
  /** Kurs milik user untuk semua mata uang akun (+ mata uang tambahan dari pemanggil). */
  rate: RateLookup;
};

/** Profil + akun + kurs. `extraCurrencies`: mata uang lain yang perlu dikonversi pemanggil (mis. pembayaran utang). */
export async function loadWealthContext(userId: string, extraCurrencies: Iterable<string> = []): Promise<WealthContext> {
  const [profile, allAccounts] = await Promise.all([
    db.userProfile.findUnique({ where: { userId }, select: { baseCurrency: true, emergencyFundTargetMonths: true } }),
    db.account.findMany({
      where: { userId },
      select: { id: true, type: true, currency: true, includeInNetWorth: true, isLiquid: true },
    }),
  ]);
  const baseCurrency = profile?.baseCurrency ?? "IDR";
  const rate = await loadRates(userId, [...allAccounts.map((a) => a.currency), ...extraCurrencies], baseCurrency);
  return {
    baseCurrency,
    emergencyFundTargetMonths: profile?.emergencyFundTargetMonths ?? 6,
    accounts: allAccounts
      .filter((a) => a.includeInNetWorth)
      .map((a) => ({ id: a.id, type: a.type, currency: a.currency, isLiquid: a.isLiquid })),
    rate,
  };
}


/**
 * Kekayaan pada tiap titik tanggal (urutan sama dengan `points`, duplikat dibuang), kurs pada tanggal titik.
 * Satu query saldo per (akun, hari) sampai titik terakhir, lalu kumulatif di memori.
 * Titik yang jatuh sebelum data apa pun tetap dikembalikan (nilai 0); pemangkasan dilakukan pemanggil.
 */
export async function getNetWorthSeries(
  userId: string,
  points: DateOnly[],
  ctx: WealthContext,
): Promise<{ snapshots: WealthSnapshot[]; missing: string[] }> {
  const pts = [...new Set(points)];
  if (pts.length === 0) return { snapshots: [], missing: [] };
  const last = pts.reduce((a, b) => (compareDates(a, b) >= 0 ? a : b));

  const [debtData, portfolioData, rows] = await Promise.all([
    getDebtBalances(userId, pts, ctx.baseCurrency),
    getPortfolioValues(userId, pts, ctx.baseCurrency, ctx.rate),
    ctx.accounts.length === 0
      ? Promise.resolve([])
      : db.$queryRaw<{ d: string; account_id: string; amount: string }[]>`
          SELECT to_char(e.transaction_date, 'YYYY-MM-DD') AS d, e.account_id, SUM(e.amount)::text AS amount
          FROM transaction_entries e
          JOIN transactions t ON t.id = e.transaction_id AND t.deleted_at IS NULL
          WHERE e.user_id = ${userId}::uuid
            AND e.account_id = ANY(${ctx.accounts.map((a) => a.id)}::uuid[])
            AND e.transaction_date <= ${toDbDate(last)}
          GROUP BY 1, 2`,
  ]);

  const missing = new Set<string>([...debtData.missing, ...portfolioData.missing]);
  const perPoint = balancesAtPoints(
    rows.map((r) => ({ date: r.d, accountId: r.account_id, amount: r.amount })),
    pts,
  );
  const snapshots = pts.map((date) => ({
    date,
    ...computeWealth(
      ctx.accounts,
      perPoint.get(date)!,
      date,
      ctx.rate,
      missing,
      debtData.balances.get(date)!,
      portfolioData.values.get(date)!,
    ),
  }));
  return { snapshots, missing: [...missing].sort() };
}

export { balancesAtPoints, computeWealth, hasWealth, trimLeadingEmpty } from "./net-worth.calculations";
export type { BalanceRow, Wealth, WealthAccount, WealthSnapshot } from "./net-worth.calculations";
