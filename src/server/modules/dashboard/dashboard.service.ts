import "server-only";
import type { AccountType, AssetClass } from "@/generated/prisma/enums";
import {
  addDays,
  addMonths,
  compareDates,
  diffInDays,
  endOfMonth,
  startOfMonth,
  startOfWeek,
  today,
  toDbDate,
  type DateOnly,
  type DateRange,
} from "@/lib/dates";
import { money, safeRatio, toApiString, ZERO, type Money } from "@/lib/money";
import { db } from "@/server/db";
import { loadRates, type RateLookup } from "@/server/modules/fx/rates";
import { getDebtBalances, type DebtBalance } from "@/server/modules/debts/debts.service";
import { getPortfolioValues, type PortfolioValue } from "@/server/modules/investments/investments.service";
import { getAccountBalances } from "@/server/modules/ledger/balances";
import { listTransactionsQuery } from "@/server/modules/transactions/transactions.schema";
import { listTransactions } from "@/server/modules/transactions/transactions.service";
import { resolveDashboardRange, type DashboardQuery } from "./dashboard.schema";
import type {
  AllocationSlice,
  CategorySlice,
  DashboardData,
  FlowPoint,
  FlowSummary,
  Granularity,
  NetWorthPoint,
} from "./dashboard.types";

export type * from "./dashboard.types";

/**
 * Dashboard: semua angka dihitung dari record DB (ledger), tidak ada angka yang disimpan.
 * Rumus mengikuti docs/01-arsitektur.md §6 dan docs/05-dashboard.md. Akun mata uang lain
 * dikonversi dengan kurs `fx_rates` pada tanggal transaksi (arus kas) atau tanggal posisi (saldo).
 */

const MAX_CATEGORY_SLICES = 6;
const HISTORY_MONTHS = 12;

/** Granularitas grafik pemasukan vs pengeluaran menurut panjang periode. */
export function granularityFor(range: DateRange): Granularity {
  const days = diffInDays(range.start, range.end) + 1;
  if (days <= 31) return "day";
  if (days <= 92) return "week";
  return "month";
}

/** Awal bucket untuk tanggal d (minggu dimulai Senin). */
export function bucketStart(d: DateOnly, g: Granularity): DateOnly {
  if (g === "day") return d;
  if (g === "week") return startOfWeek(d);
  return startOfMonth(d);
}

/** Semua bucket dalam rentang (termasuk yang kosong), berurutan. */
export function bucketsIn(range: DateRange, g: Granularity): DateOnly[] {
  const out: DateOnly[] = [];
  let b = bucketStart(range.start, g);
  while (compareDates(b, range.end) <= 0) {
    out.push(b);
    b = g === "day" ? addDays(b, 1) : g === "week" ? addDays(b, 7) : addMonths(b, 1);
  }
  return out;
}

/** Titik riwayat net worth: akhir tiap bulan, titik terakhir = asOf. */
export function netWorthPoints(asOf: DateOnly, months = HISTORY_MONTHS): DateOnly[] {
  const out: DateOnly[] = [];
  for (let i = months - 1; i >= 1; i--) out.push(endOfMonth(addMonths(startOfMonth(asOf), -i)));
  out.push(asOf);
  return out;
}

/**
 * Periode pembanding yang adil: bila periode ini belum selesai (akhir > hari ini),
 * periode sebelumnya dipotong ke jumlah hari yang sama (mis. 1–13 Des vs 1–13 Nov).
 */
export function comparablePrevious(range: DateRange, previous: DateRange, now: DateOnly): { range: DateRange; truncated: boolean } {
  if (compareDates(range.end, now) <= 0 || compareDates(range.start, now) > 0) return { range: previous, truncated: false };
  const elapsed = diffInDays(range.start, now);
  const end = addDays(previous.start, elapsed);
  if (compareDates(end, previous.end) >= 0) return { range: previous, truncated: false };
  return { range: { start: previous.start, end }, truncated: true };
}

// ---------------------------------------------------------------------------
// Arus kas
// ---------------------------------------------------------------------------

/** Satu baris = total entry per tanggal, tipe, mata uang (dan kategori induk untuk pengeluaran). */
type FlowRow = {
  date: string;
  type: "INCOME" | "EXPENSE";
  currency: string;
  root: string | null;
  name: string | null;
  total: string;
};

/**
 * Σ entry INCOME/EXPENSE per hari, transaksi yang belum dihapus, dalam rentang inklusif.
 * Dikelompokkan per hari agar setiap angka dikonversi dengan kurs tanggal transaksinya,
 * sehingga kartu, grafik, dan kategori selalu menjumlah ke angka yang sama.
 */
async function flowRows(userId: string, range: DateRange): Promise<FlowRow[]> {
  return db.$queryRaw<FlowRow[]>`
    SELECT to_char(e.transaction_date, 'YYYY-MM-DD') AS date,
           t.type::text AS type, a.currency,
           CASE WHEN t.type = 'EXPENSE' THEN COALESCE(c.parent_id, c.id) END AS root,
           CASE WHEN t.type = 'EXPENSE' THEN COALESCE(p.name, c.name) END AS name,
           SUM(e.amount)::text AS total
    FROM transaction_entries e
    JOIN transactions t ON t.id = e.transaction_id
    JOIN accounts a ON a.id = e.account_id
    LEFT JOIN categories c ON c.id = e.category_id
    LEFT JOIN categories p ON p.id = c.parent_id
    WHERE e.user_id = ${userId}::uuid
      AND t.deleted_at IS NULL
      AND t.type IN ('INCOME', 'EXPENSE')
      AND e.transaction_date BETWEEN ${toDbDate(range.start)} AND ${toDbDate(range.end)}
    GROUP BY 1, 2, 3, 4, 5`;
}

type ConvertedRow = FlowRow & { value: Money };

/** Konversi ke mata uang dasar dengan kurs tanggal transaksi; mata uang tanpa kurs dicatat di `missing`. */
function convertRows(rows: FlowRow[], rate: RateLookup, missing: Set<string>): ConvertedRow[] {
  const out: ConvertedRow[] = [];
  for (const r of rows) {
    const fx = rate(r.currency, r.date as DateOnly);
    if (!fx) {
      missing.add(r.currency);
      continue;
    }
    out.push({ ...r, value: money(r.total).times(fx) });
  }
  return out;
}

function inRange(date: string, range: DateRange) {
  return date >= range.start && date <= range.end;
}

/** Pemasukan = Σ entry INCOME; Pengeluaran = −Σ entry EXPENSE (refund otomatis mengurangi). */
function toFlowPoints(rows: ConvertedRow[], range: DateRange, g: Granularity): FlowPoint[] {
  const buckets = bucketsIn(range, g);
  const acc = new Map<string, { income: Money; expense: Money }>(buckets.map((b) => [b, { income: ZERO, expense: ZERO }]));
  for (const r of rows) {
    if (!inRange(r.date, range)) continue;
    const slot = acc.get(bucketStart(r.date as DateOnly, g));
    if (!slot) continue;
    if (r.type === "INCOME") slot.income = slot.income.plus(r.value);
    else slot.expense = slot.expense.minus(r.value);
  }
  return buckets.map((b) => {
    const { income, expense } = acc.get(b)!;
    return { bucket: b, income: toApiString(income), expense: toApiString(expense), net: toApiString(income.minus(expense)) };
  });
}

function summarize(rows: ConvertedRow[], range: DateRange): FlowSummary {
  let income = ZERO;
  let expense = ZERO;
  for (const r of rows) {
    if (!inRange(r.date, range)) continue;
    if (r.type === "INCOME") income = income.plus(r.value);
    else expense = expense.minus(r.value);
  }
  const net = income.minus(expense);
  return {
    income: toApiString(income),
    expense: toApiString(expense),
    net: toApiString(net),
    savingRate: income.greaterThan(0) ? safeRatio(net, income)!.toNumber() : null,
  };
}

/** Pengeluaran per kategori induk (subkategori digabung); 5 terbesar + "Lainnya". */
function expenseByCategory(rows: ConvertedRow[], range: DateRange): CategorySlice[] {
  const totals = new Map<string, { name: string; amount: Money }>();
  for (const r of rows) {
    if (r.type !== "EXPENSE" || !inRange(r.date, range)) continue;
    const key = r.root ?? "none";
    const cur = totals.get(key) ?? { name: r.name ?? "Tanpa kategori", amount: ZERO };
    cur.amount = cur.amount.minus(r.value);
    totals.set(key, cur);
  }
  const positive = [...totals.entries()]
    .filter(([, v]) => v.amount.greaterThan(0))
    .sort((a, b) => b[1].amount.comparedTo(a[1].amount));
  const grand = positive.reduce((s, [, v]) => s.plus(v.amount), ZERO);
  if (grand.isZero()) return [];

  const slice = (id: string, name: string, amount: Money): CategorySlice => ({
    categoryId: id === "none" ? null : id,
    name,
    amount: toApiString(amount),
    share: amount.dividedBy(grand).toNumber(),
  });
  // Bila hanya satu kategori tersisa, tampilkan namanya sendiri alih-alih "Lainnya (1 kategori)".
  const headCount = positive.length <= MAX_CATEGORY_SLICES ? positive.length : MAX_CATEGORY_SLICES - 1;
  const slices = positive.slice(0, headCount).map(([id, v]) => slice(id, v.name, v.amount));
  const tail = positive.slice(headCount);
  if (tail.length > 0) {
    const rest = tail.reduce((s, [, v]) => s.plus(v.amount), ZERO);
    slices.push({ ...slice("none", "", rest), name: `Lainnya (${tail.length} kategori)` });
  }
  return slices;
}

// ---------------------------------------------------------------------------
// Kekayaan
// ---------------------------------------------------------------------------

type WealthAccount = { id: string; type: AccountType; currency: string };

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
function computeWealth(
  accounts: WealthAccount[],
  balances: Map<string, Money>,
  date: DateOnly,
  rate: RateLookup,
  missing: Set<string>,
  debt: DebtBalance,
  portfolio: PortfolioValue,
) {
  let assets = debt.receivable.plus(portfolio.total);
  let liabilities = debt.payable;
  let savings = ZERO;
  let investment = portfolio.total;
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
  }
  return { assets, liabilities, savings, investment, byType, portfolio, debtPayable: debt.payable, debtReceivable: debt.receivable };
}

async function netWorthHistory(
  userId: string,
  accounts: WealthAccount[],
  asOf: DateOnly,
  rate: RateLookup,
  missing: Set<string>,
  debts: Map<DateOnly, DebtBalance>,
  portfolios: Map<DateOnly, PortfolioValue>,
): Promise<NetWorthPoint[]> {
  if (accounts.length === 0) return [];
  const points = netWorthPoints(asOf);
  const rows = await db.$queryRaw<{ d: string; account_id: string; balance: string }[]>`
    SELECT to_char(p.d, 'YYYY-MM-DD') AS d, e.account_id, SUM(e.amount)::text AS balance
    FROM unnest(${points}::date[]) AS p(d)
    JOIN transaction_entries e ON e.user_id = ${userId}::uuid AND e.transaction_date <= p.d
    JOIN transactions t ON t.id = e.transaction_id AND t.deleted_at IS NULL
    WHERE e.account_id = ANY(${accounts.map((a) => a.id)}::uuid[])
    GROUP BY 1, 2`;

  const perPoint = new Map<string, Map<string, Money>>(points.map((p) => [p, new Map()]));
  for (const r of rows) perPoint.get(r.d)?.set(r.account_id, money(r.balance));

  const history = points.map((date) => {
    const w = computeWealth(accounts, perPoint.get(date)!, date, rate, missing, debts.get(date)!, portfolios.get(date)!);
    return {
      date,
      assets: toApiString(w.assets),
      liabilities: toApiString(w.liabilities),
      netWorth: toApiString(w.assets.minus(w.liabilities)),
    };
  });
  // Bulan-bulan sebelum ada data sama sekali tidak ditampilkan.
  const first = history.findIndex((h) => !money(h.assets).isZero() || !money(h.liabilities).isZero());
  return first === -1 ? [] : history.slice(first);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function getDashboard(
  userId: string,
  q: DashboardQuery,
  opts: { includeRecent?: boolean } = {},
): Promise<DashboardData> {
  const now = today();
  const { range, previous: fullPrevious } = resolveDashboardRange(q, now);
  const previous = comparablePrevious(range, fullPrevious, now);
  const asOf = compareDates(range.end, now) > 0 ? now : range.end;
  const granularity = granularityFor(range);
  const cashFlowRange: DateRange = { start: startOfMonth(addMonths(range.end, -(HISTORY_MONTHS - 1))), end: range.end };

  const [profile, allAccounts] = await Promise.all([
    db.userProfile.findUnique({ where: { userId }, select: { baseCurrency: true } }),
    db.account.findMany({ where: { userId }, select: { id: true, type: true, currency: true, includeInNetWorth: true } }),
  ]);
  const baseCurrency = profile?.baseCurrency ?? "IDR";
  // Termasuk akun yang diarsipkan: saldo masa lalunya tetap bagian dari kekayaan saat itu,
  // dan akun arsip yang bersaldo 0 tidak memengaruhi angka hari ini.
  const accounts = allAccounts.filter((a) => a.includeInNetWorth);
  const rate = await loadRates(
    userId,
    allAccounts.map((a) => a.currency),
    baseCurrency,
  );
  const missing = new Set<string>();

  // Satu query arus kas mencakup periode, periode pembanding, dan 12 bulan arus kas.
  const flowRange: DateRange = {
    start: [range.start, previous.range.start, cashFlowRange.start].sort()[0] as DateOnly,
    end: [range.end, previous.range.end, cashFlowRange.end].sort().at(-1) as DateOnly,
  };

  // Sisa utang/piutang per titik riwayat (titik terakhir = asOf), kurs pada tanggal titik.
  const points = netWorthPoints(asOf);
  const debtData = await getDebtBalances(userId, points, baseCurrency);
  for (const c of debtData.missing) missing.add(c);
  // Nilai pasar portofolio per titik (kuantitas, harga, dan kurs pada tanggal titik).
  const portfolioData = await getPortfolioValues(userId, points, baseCurrency, rate);
  for (const c of portfolioData.missing) missing.add(c);

  const [balances, rawFlows, history, recent] = await Promise.all([
    getAccountBalances(userId, { accountIds: accounts.map((a) => a.id), asOf }),
    flowRows(userId, flowRange),
    netWorthHistory(userId, accounts, asOf, rate, missing, debtData.balances, portfolioData.values),
    opts.includeRecent ? listTransactions(userId, listTransactionsQuery.parse({ pageSize: "8" })) : null,
  ]);
  const flows = convertRows(rawFlows, rate, missing);

  const wealth = computeWealth(accounts, balances, asOf, rate, missing, debtData.balances.get(asOf)!, portfolioData.values.get(asOf)!);
  // Slice jenis akun (INVESTMENT = kas RDN) + slice per kelas aset; porsi terhadap jumlah keduanya.
  const parts: { group: "account" | "asset"; type: AccountType | AssetClass; amount: Money }[] = [
    ...[...wealth.byType.entries()].map(([type, amount]) => ({ group: "account" as const, type, amount })),
    ...[...wealth.portfolio.byClass.entries()]
      .filter(([, amount]) => amount.greaterThan(0))
      .map(([type, amount]) => ({ group: "asset" as const, type, amount })),
  ];
  const allocationTotal = parts.reduce((s, p) => s.plus(p.amount), ZERO);
  const allocation = parts
    .map((p) => ({ ...p, amount: toApiString(p.amount), share: p.amount.dividedBy(allocationTotal).toNumber() }))
    .sort((a, b) => b.share - a.share) as AllocationSlice[];

  return {
    baseCurrency,
    period: q.period,
    range,
    previous: previous.range,
    previousTruncated: previous.truncated,
    asOf,
    wealth: {
      totalAssets: toApiString(wealth.assets),
      totalLiabilities: toApiString(wealth.liabilities),
      netWorth: toApiString(wealth.assets.minus(wealth.liabilities)),
      totalSavings: toApiString(wealth.savings),
      investmentValue: toApiString(wealth.investment),
      portfolioValue: toApiString(wealth.portfolio.total),
      debtPayable: toApiString(wealth.debtPayable),
      debtReceivable: toApiString(wealth.debtReceivable),
    },
    flow: { ...summarize(flows, range), previous: summarize(flows, previous.range) },
    granularity,
    incomeExpense: toFlowPoints(flows, range, granularity),
    monthlyCashFlow: toFlowPoints(flows, cashFlowRange, "month"),
    expenseByCategory: expenseByCategory(flows, range),
    allocation,
    netWorthHistory: history,
    ...(recent ? { recent: recent.items } : {}),
    missingRates: [...missing].sort(),
  };
}
