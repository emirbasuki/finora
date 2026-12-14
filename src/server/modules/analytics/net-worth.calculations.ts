import type { AccountType } from "@/generated/prisma/enums";
import type { DateOnly } from "@/lib/dates";
import { money, roundToStorage, ZERO, type Money } from "@/lib/money";
import type { DebtBalance } from "@/server/modules/debts/debts.service";
import type { RateLookup } from "@/server/modules/fx/rates";
import type { PortfolioValue } from "@/server/modules/investments/investments.service";

/** Bagian murni (tanpa DB) dari net-worth.ts agar bisa diuji unit. */

export type WealthAccount = { id: string; type: AccountType; currency: string; isLiquid: boolean };

export type Wealth = {
  assets: Money;
  liabilities: Money;
  savings: Money;
  /** Kas di akun bertipe INVESTMENT + nilai pasar portofolio. */
  investment: Money;
  /** Σ saldo akun likuid (is_liquid) dalam mata uang dasar; bisa negatif. */
  liquid: Money;
  byType: Map<AccountType, Money>;
  portfolio: PortfolioValue;
  debtPayable: Money;
  debtReceivable: Money;
};

/**
 * Total aset = Σ max(saldo, 0); total liabilitas = Σ max(−saldo, 0) (docs §6).
 * Kartu kredit yang lebih bayar otomatis jadi aset; rekening minus otomatis jadi liabilitas.
 * Sisa utang (PAYABLE) menambah liabilitas dan sisa piutang (RECEIVABLE) menambah aset; keduanya sudah
 * dalam mata uang dasar pada tanggal `date`. Tidak dobel: uang pinjaman yang masuk ke akun menambah
 * saldo akun DAN sisa utang, jadi net worth tidak berubah saat pencairan.
 * Nilai pasar portofolio (`portfolio`, mata uang dasar) menambah total aset dan nilai investasi. Tidak dobel:
 * pembelian memindahkan kas akun INVESTMENT menjadi posisi senilai biaya beli, jadi net worth hanya berubah
 * oleh selisih harga pasar dan fee.
 */
export function computeWealth(
  accounts: WealthAccount[],
  balances: Map<string, Money>,
  date: DateOnly,
  rate: RateLookup,
  missing: Set<string>,
  debt: DebtBalance,
  portfolio: PortfolioValue,
): Wealth {
  let assets = debt.receivable.plus(portfolio.total);
  let liabilities = debt.payable;
  let savings = ZERO;
  let investment = portfolio.total;
  let liquid = ZERO;
  const byType = new Map<AccountType, Money>();
  for (const a of accounts) {
    const balance = balances.get(a.id) ?? ZERO;
    if (balance.isZero()) continue;
    const fx = rate(a.currency, date);
    if (!fx) {
      missing.add(a.currency);
      continue;
    }
    const value = balance.times(fx);
    if (value.greaterThan(0)) {
      assets = assets.plus(value);
      byType.set(a.type, (byType.get(a.type) ?? ZERO).plus(value));
    } else {
      liabilities = liabilities.minus(value);
    }
    if (a.type === "SAVINGS") savings = savings.plus(value);
    if (a.type === "INVESTMENT") investment = investment.plus(value);
    if (a.isLiquid) liquid = liquid.plus(value);
  }
  return { assets, liabilities, savings, investment, liquid, byType, portfolio, debtPayable: debt.payable, debtReceivable: debt.receivable };
}

export type BalanceRow = { date: string; accountId: string; amount: string };

/**
 * Saldo tiap akun pada tiap titik, dari total entry per (akun, tanggal). Murni (tanpa DB):
 * entry bertanggal sama dengan titik ikut dihitung (inklusif). Kumulatif satu kali sapuan,
 * jadi biaya O(entry + titik × akun), bukan O(titik × entry).
 */
export function balancesAtPoints(rows: BalanceRow[], points: DateOnly[]): Map<DateOnly, Map<string, Money>> {
  const sorted = [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const ordered = [...new Set(points)].sort();
  const result = new Map<DateOnly, Map<string, Money>>();
  const running = new Map<string, Money>();
  let i = 0;
  for (const p of ordered) {
    while (i < sorted.length && sorted[i]!.date <= p) {
      const r = sorted[i]!;
      running.set(r.accountId, (running.get(r.accountId) ?? ZERO).plus(money(r.amount)));
      i++;
    }
    result.set(p, new Map(running));
  }
  return result;
}

export type WealthSnapshot = Wealth & { date: DateOnly };

/** Ada aset atau liabilitas (setelah dibulatkan ke skala penyimpanan, seperti yang tampil di API). */
export function hasWealth(w: Pick<Wealth, "assets" | "liabilities">): boolean {
  return !roundToStorage(w.assets).isZero() || !roundToStorage(w.liabilities).isZero();
}

/** Bulan-bulan sebelum ada data sama sekali tidak ditampilkan. */
export function trimLeadingEmpty<T extends Pick<Wealth, "assets" | "liabilities">>(series: T[]): T[] {
  const first = series.findIndex(hasWealth);
  return first === -1 ? [] : series.slice(first);
}
