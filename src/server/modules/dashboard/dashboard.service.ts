import "server-only";
import type { AccountType, AssetClass } from "@/generated/prisma/enums";
import {
  addDays,
  addMonths,
  comparablePrevious,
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
import { getNetWorthSeries, loadWealthContext, trimLeadingEmpty } from "@/server/modules/analytics/net-worth";
import type { RateLookup } from "@/server/modules/fx/rates";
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

export { comparablePrevious };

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

  const wealthCtx = await loadWealthContext(userId);
  const { baseCurrency, accounts, rate } = wealthCtx;
  const missing = new Set<string>();

  // Satu query arus kas mencakup periode, periode pembanding, dan 12 bulan arus kas.
  const flowRange: DateRange = {
    start: [range.start, previous.range.start, cashFlowRange.start].sort()[0] as DateOnly,
    end: [range.end, previous.range.end, cashFlowRange.end].sort().at(-1) as DateOnly,
  };

  // Kekayaan per titik riwayat (titik terakhir = asOf): saldo, sisa utang/piutang, dan nilai portofolio,
  // semuanya dengan kurs pada tanggal titik. Dihitung modul analitik agar identik dengan halaman analitik.
  const points = netWorthPoints(asOf);
  const [series, rawFlows, recent] = await Promise.all([
    getNetWorthSeries(userId, points, wealthCtx),
    flowRows(userId, flowRange),
    opts.includeRecent ? listTransactions(userId, listTransactionsQuery.parse({ pageSize: "8" })) : null,
  ]);
  for (const c of series.missing) missing.add(c);
  const flows = convertRows(rawFlows, rate, missing);

  const wealth = series.snapshots.find((p) => p.date === asOf)!;
  // Tanpa akun yang ikut kekayaan, grafik riwayat kosong; bulan sebelum ada data dipangkas.
  const history: NetWorthPoint[] =
    accounts.length === 0
      ? []
      : trimLeadingEmpty(series.snapshots).map((w) => ({
          date: w.date,
          assets: toApiString(w.assets),
          liabilities: toApiString(w.liabilities),
          netWorth: toApiString(w.assets.minus(w.liabilities)),
        }));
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
