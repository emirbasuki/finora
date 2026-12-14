import "server-only";
import {
  addMonthsKey,
  endOfYear,
  monthKey,
  monthRange,
  monthStart,
  monthsBetween,
  startOfYear,
  today as todayFn,
  toDbDate,
  type DateOnly,
  type DateRange,
  type YearMonth,
} from "@/lib/dates";
import { money, toApiString, ZERO, type Money } from "@/lib/money";
import { db } from "@/server/db";
import { Errors } from "@/server/lib/errors";
import { netWorthPoints } from "@/server/modules/dashboard/dashboard.service";
import type { RateLookup } from "@/server/modules/fx/rates";
import {
  buildHealthMetrics,
  buildYearTable,
  categoryTotals,
  compareCategories,
  comparePeriods,
  comparisonRanges,
  monthlyTotals,
  ratioString,
  sumFlows,
  toFlowTotals,
  windowFor,
} from "./analytics.calculations";
import { NET_WORTH_RANGE_MONTHS } from "./analytics.schema";
import type {
  AnalyticsData,
  CategoryFlowRow,
  CategoryMonthlyRow,
  ConvertedFlow,
  MonthlySeriesRow,
  NetWorthChange,
  NetWorthHistoryData,
  NetWorthHistoryPoint,
  NetWorthRange,
  WealthSummary,
} from "./analytics.types";
import {
  getNetWorthSeries,
  hasWealth,
  loadWealthContext,
  trimLeadingEmpty,
  type WealthContext,
  type WealthSnapshot,
} from "./net-worth";

export type * from "./analytics.types";

/**
 * Analitik: semua angka dihitung langsung dari ledger (tidak ada yang disimpan), dengan definisi
 * arus kas yang sama dengan dashboard (refund mengurangi, transfer & penyesuaian tidak dihitung,
 * kurs pada tanggal transaksi) dan kekayaan dari net-worth.ts (kurs pada tanggal posisi).
 */

/** Titik riwayat net worth untuk insight: 13 titik akhir bulan (12 bulan ke belakang), titik terakhir = asOf. */
export const INSIGHT_HISTORY_POINTS = 13;
/** Batas jumlah bulan pada deret bulanan laporan. */
export const MAX_SERIES_MONTHS = 120;

type Opts = { now?: DateOnly };

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

/** Σ entry INCOME/EXPENSE per hari, tipe, mata uang, dan kategori induk (pemasukan maupun pengeluaran). */
async function categoryFlowRows(userId: string, range: DateRange): Promise<CategoryFlowRow[]> {
  const rows = await db.$queryRaw<
    { date: string; type: "INCOME" | "EXPENSE"; currency: string; category_id: string | null; category: string | null; total: string }[]
  >`
    SELECT to_char(e.transaction_date, 'YYYY-MM-DD') AS date,
           t.type::text AS type, a.currency,
           COALESCE(c.parent_id, c.id) AS category_id,
           COALESCE(p.name, c.name) AS category,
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
  return rows.map((r) => ({
    date: r.date,
    type: r.type,
    currency: r.currency,
    categoryId: r.category_id,
    category: r.category,
    total: r.total,
  }));
}

/** Bulan transaksi pertama (pemasukan/pengeluaran) user, null bila belum ada. */
/**
 * Bulan pertama yang dihitung di jendela W: bulan transaksi pemasukan/pengeluaran pertama, KECUALI bila
 * pencatatan (transaksi apa pun, termasuk saldo awal) baru dimulai di tengah bulan itu. Bulan yang tidak
 * penuh dilewati agar rata-rata pengeluaran (dana darurat) dan saving rate tidak memakai potongan beberapa hari.
 */
async function firstFlowMonth(userId: string): Promise<YearMonth | null> {
  const rows = await db.$queryRaw<{ flow: string | null; tracked: string | null }[]>`
    SELECT
      (SELECT to_char(MIN(e.transaction_date), 'YYYY-MM-DD')
         FROM transaction_entries e
         JOIN transactions t ON t.id = e.transaction_id
        WHERE e.user_id = ${userId}::uuid AND t.deleted_at IS NULL AND t.type IN ('INCOME', 'EXPENSE')) AS flow,
      (SELECT to_char(MIN(e.transaction_date), 'YYYY-MM-DD')
         FROM transaction_entries e
         JOIN transactions t ON t.id = e.transaction_id
        WHERE e.user_id = ${userId}::uuid AND t.deleted_at IS NULL) AS tracked`;
  const flow = rows[0]?.flow ?? null;
  const tracked = rows[0]?.tracked ?? null;
  if (!flow) return null;
  const month = flow.slice(0, 7) as YearMonth;
  const startedMidMonth = tracked !== null && tracked.slice(0, 7) === month && tracked.slice(8, 10) !== "01";
  return startedMidMonth ? addMonthsKey(month, 1) : month;
}

type PaymentRow = { date: string; currency: string; total: string };

/** Pembayaran utang PAYABLE (bukan dihapusbukukan): pokok + bunga per hari dan mata uang utang. */
async function debtPaymentRows(userId: string, range: DateRange): Promise<PaymentRow[]> {
  return db.$queryRaw<PaymentRow[]>`
    SELECT to_char(p.payment_date, 'YYYY-MM-DD') AS date, d.currency,
           SUM(p.principal_amount + p.interest_amount)::text AS total
    FROM debt_payments p
    JOIN debts d ON d.id = p.debt_id
    WHERE p.user_id = ${userId}::uuid
      AND d.kind = 'PAYABLE'
      AND d.status <> 'WRITTEN_OFF'
      AND p.payment_date BETWEEN ${toDbDate(range.start)} AND ${toDbDate(range.end)}
    GROUP BY 1, 2`;
}

/** Konversi ke mata uang dasar dengan kurs tanggal transaksi; mata uang tanpa kurs dicatat di `missing`. */
function convertFlows(rows: CategoryFlowRow[], rate: RateLookup, missing: Set<string>): ConvertedFlow[] {
  const out: ConvertedFlow[] = [];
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

function sumPayments(rows: PaymentRow[], rate: RateLookup, missing: Set<string>): Money {
  let total = ZERO;
  for (const r of rows) {
    const fx = rate(r.currency, r.date as DateOnly);
    if (!fx) {
      missing.add(r.currency);
      continue;
    }
    total = total.plus(money(r.total).times(fx));
  }
  return total;
}

// ---------------------------------------------------------------------------
// Analitik bulanan
// ---------------------------------------------------------------------------

/** Data mentah yang dipakai ulang oleh insight agar konteks dibangun sekali. */
export type AnalyticsRaw = {
  now: DateOnly;
  wealthCtx: WealthContext;
  /** Arus kas terkonversi: awal tahun (R−1) sampai akhir tahun R. */
  flows: ConvertedFlow[];
  /** 13 titik akhir bulan, titik terakhir = asOf (belum dipangkas). */
  snapshots: WealthSnapshot[];
};

export type AnalyticsBundle = { data: AnalyticsData; raw: AnalyticsRaw };

function wealthSummary(w: WealthSnapshot): WealthSummary {
  return {
    totalAssets: toApiString(w.assets),
    totalLiabilities: toApiString(w.liabilities),
    netWorth: toApiString(w.assets.minus(w.liabilities)),
    investmentValue: toApiString(w.investment),
    portfolioValue: toApiString(w.portfolio.total),
    debtPayable: toApiString(w.debtPayable),
    debtReceivable: toApiString(w.debtReceivable),
    liquidBalance: toApiString(w.liquid),
  };
}

/**
 * Analitik untuk bulan referensi (default bulan ini): metrik kesehatan, MoM/YoY/YTD, kategori, tabel tahunan.
 * Bulan setelah bulan ini ditolak (400). `now` hanya untuk pengujian.
 */
export async function getAnalyticsBundle(userId: string, q: { month?: YearMonth } & Opts = {}): Promise<AnalyticsBundle> {
  const now = q.now ?? todayFn();
  const currentMonth = monthKey(now);
  const month = q.month ?? currentMonth;
  if (month > currentMonth) throw Errors.badRequest("Bulan tidak boleh melebihi bulan ini.");
  const running = month === currentMonth;
  const monthEnd = monthRange(month).end;
  const asOf = monthEnd > now ? now : monthEnd;

  const firstMonth = await firstFlowMonth(userId);
  const window = windowFor(month, now, firstMonth);
  const year = Number(month.slice(0, 4));
  // Arus kas berhenti di hari ini: transaksi bertanggal masa depan belum terjadi, sehingga tidak ikut dihitung
  // di tabel tahunan, perbandingan, maupun laporan (konsisten dengan kekayaan per hari ini).
  const yearEnd = endOfYear(`${year}-01-01` as DateOnly);
  const flowRange: DateRange = { start: startOfYear(`${year - 1}-01-01` as DateOnly), end: yearEnd > now ? now : yearEnd };

  // Bulan sebelum bulan pertama yang dihitung (termasuk bulan awal yang tidak penuh) tidak ikut dijumlah,
  // sama seperti tidak ikut sebagai pembagi n.
  const firstStart = firstMonth ? monthStart(firstMonth) : null;
  const sumRange: DateRange = {
    start: firstStart && firstStart > window.start ? firstStart : window.start,
    end: window.end,
  };
  const payments = await debtPaymentRows(userId, sumRange);
  const wealthCtx = await loadWealthContext(
    userId,
    payments.map((p) => p.currency),
  );
  const [rawFlows, series] = await Promise.all([
    categoryFlowRows(userId, flowRange),
    getNetWorthSeries(userId, netWorthPoints(asOf, INSIGHT_HISTORY_POINTS), wealthCtx),
  ]);
  const missing = new Set<string>(series.missing);
  const flows = convertFlows(rawFlows, wealthCtx.rate, missing);
  const debtPaid = sumPayments(payments, wealthCtx.rate, missing);

  const wealth = series.snapshots.at(-1)!;
  const w = sumFlows(flows, sumRange);
  const health = buildHealthMetrics({
    n: window.n,
    income: w.income,
    expense: w.expense,
    liquid: wealth.liquid,
    assets: wealth.assets,
    liabilities: wealth.liabilities,
    investment: wealth.investment,
    debtPaid,
    targetMonths: wealthCtx.emergencyFundTargetMonths,
  });

  const ranges = comparisonRanges(month, now);
  const data: AnalyticsData = {
    baseCurrency: wealthCtx.baseCurrency,
    month,
    running,
    asOf,
    hasData: firstMonth !== null || series.snapshots.some(hasWealth),
    window,
    emergencyFundTargetMonths: wealthCtx.emergencyFundTargetMonths,
    wealth: wealthSummary(wealth),
    health,
    mom: comparePeriods("mom", ranges.mom, flows),
    yoy: comparePeriods("yoy", ranges.yoy, flows),
    ytd: comparePeriods("ytd", ranges.ytd, flows),
    categories: compareCategories(
      categoryTotals(flows, ranges.mom.current),
      categoryTotals(flows, ranges.mom.previous),
      categoryTotals(flows, ranges.yoy.previous),
    ),
    yearly: { current: buildYearTable(flows, year), previous: buildYearTable(flows, year - 1) },
    missingRates: [...missing].sort(),
  };
  return { data, raw: { now, wealthCtx, flows, snapshots: series.snapshots } };
}

export async function getAnalytics(userId: string, q: { month?: YearMonth } & Opts = {}): Promise<AnalyticsData> {
  return (await getAnalyticsBundle(userId, q)).data;
}

// ---------------------------------------------------------------------------
// Riwayat net worth
// ---------------------------------------------------------------------------

function toHistoryPoint(w: WealthSnapshot): NetWorthHistoryPoint {
  return {
    date: w.date,
    assets: toApiString(w.assets),
    liabilities: toApiString(w.liabilities),
    netWorth: toApiString(w.assets.minus(w.liabilities)),
    portfolioValue: toApiString(w.portfolio.total),
    debtPayable: toApiString(w.debtPayable),
    debtReceivable: toApiString(w.debtReceivable),
  };
}

function changeFrom(latest: WealthSnapshot, base: WealthSnapshot | undefined): NetWorthChange | null {
  if (!base || !hasWealth(base)) return null;
  const cur = latest.assets.minus(latest.liabilities);
  const prev = base.assets.minus(base.liabilities);
  const diff = cur.minus(prev);
  return {
    previousDate: base.date,
    previous: toApiString(prev),
    diff: toApiString(diff),
    change: prev.isZero() ? null : ratioString(diff.dividedBy(prev.abs())),
  };
}

/** Akhir tiap bulan sebanyak 12/36/60/120 titik, titik terakhir = hari ini; bulan sebelum ada data dibuang. */
export async function getNetWorthHistory(userId: string, q: { range?: NetWorthRange } & Opts = {}): Promise<NetWorthHistoryData> {
  const now = q.now ?? todayFn();
  const range = q.range ?? "1y";
  const count = NET_WORTH_RANGE_MONTHS[range];
  const ctx = await loadWealthContext(userId);
  // Satu titik ekstra di depan sebagai pembanding "12 bulan lalu" untuk rentang 1y.
  const { snapshots, missing } = await getNetWorthSeries(userId, netWorthPoints(now, count + 1), ctx);

  const latest = snapshots.at(-1)!;
  const trimmed = trimLeadingEmpty(snapshots);
  const shown = trimmed.length > count ? trimmed.slice(trimmed.length - count) : trimmed;
  const points = shown.map(toHistoryPoint);

  let peak: { date: DateOnly; netWorth: string } | null = null;
  let peakValue: Money | null = null;
  for (const w of shown) {
    const nw = w.assets.minus(w.liabilities);
    if (peakValue === null || nw.greaterThan(peakValue)) {
      peakValue = nw;
      peak = { date: w.date, netWorth: toApiString(nw) };
    }
  }

  return {
    baseCurrency: ctx.baseCurrency,
    range,
    asOf: now,
    points,
    summary: {
      latest: points.at(-1) ?? null,
      change1m: shown.length > 0 ? changeFrom(latest, snapshots.at(-2)) : null,
      change12m: shown.length > 0 ? changeFrom(latest, snapshots.at(-13)) : null,
      peak,
    },
    missingRates: missing,
  };
}

// ---------------------------------------------------------------------------
// Deret bulanan (untuk laporan Excel/PDF dan dataset Power Query)
// ---------------------------------------------------------------------------

function assertMonthSpan(from: YearMonth, to: YearMonth) {
  if (from > to) throw Errors.badRequest("Bulan awal harus sebelum atau sama dengan bulan akhir.");
  if (monthsBetween(from, to).length > MAX_SERIES_MONTHS) {
    throw Errors.badRequest(`Rentang maksimal ${MAX_SERIES_MONTHS} bulan.`);
  }
}

async function loadFlowsForMonths(
  userId: string,
  from: YearMonth,
  to: YearMonth,
  ctx: WealthContext,
  missing: Set<string>,
  now: DateOnly,
) {
  // Dipotong ke hari ini: transaksi bertanggal masa depan tidak dihitung (lihat getAnalytics).
  const end = monthRange(to).end;
  const rows = await categoryFlowRows(userId, { start: monthRange(from).start, end: end > now ? now : end });
  return convertFlows(rows, ctx.rate, missing);
}

/**
 * Satu baris per bulan dari `from` sampai `to`: arus kas + kekayaan akhir bulan (bulan berjalan: hari ini;
 * bulan setelah hari ini atau sebelum ada data: null). Angka sama dengan getAnalytics/dashboard.
 */
export async function getMonthlySeries(
  userId: string,
  q: { from: YearMonth; to: YearMonth } & Opts,
): Promise<{ baseCurrency: string; rows: MonthlySeriesRow[]; missingRates: string[] }> {
  assertMonthSpan(q.from, q.to);
  const now = q.now ?? todayFn();
  const ctx = await loadWealthContext(userId);
  const months = monthsBetween(q.from, q.to);
  const missing = new Set<string>();

  const pointOf = (m: YearMonth): DateOnly | null => {
    const r = monthRange(m);
    if (r.start > now) return null;
    return r.end > now ? now : r.end;
  };
  const points = months.map(pointOf).filter((p): p is DateOnly => p !== null);
  const [flows, series] = await Promise.all([
    loadFlowsForMonths(userId, q.from, q.to, ctx, missing, now),
    getNetWorthSeries(userId, points, ctx),
  ]);
  for (const c of series.missing) missing.add(c);

  // Kekayaan sebelum data pertama = null (bukan 0).
  const byDate = new Map(series.snapshots.map((s) => [s.date, s]));
  const firstWealth = series.snapshots.findIndex(hasWealth);
  const firstWealthDate = firstWealth === -1 ? null : series.snapshots[firstWealth]!.date;
  const totals = monthlyTotals(flows, months);

  const rows = months.map((m): MonthlySeriesRow => {
    const t = totals.get(m)!;
    const f = toFlowTotals(t);
    const p = pointOf(m);
    const snap = p ? byDate.get(p) : undefined;
    const known = snap && firstWealthDate !== null && p! >= firstWealthDate;
    return {
      month: m,
      ...f,
      assets: known ? toApiString(snap.assets) : null,
      liabilities: known ? toApiString(snap.liabilities) : null,
      netWorth: known ? toApiString(snap.assets.minus(snap.liabilities)) : null,
    };
  });
  return { baseCurrency: ctx.baseCurrency, rows, missingRates: [...missing].sort() };
}

/** Total per bulan per kategori induk (pemasukan dan pengeluaran), urut bulan, jenis, jumlah terbesar. */
export async function getCategoryMonthly(
  userId: string,
  q: { from: YearMonth; to: YearMonth } & Opts,
): Promise<{ baseCurrency: string; rows: CategoryMonthlyRow[]; missingRates: string[] }> {
  assertMonthSpan(q.from, q.to);
  const now = q.now ?? todayFn();
  const ctx = await loadWealthContext(userId);
  const missing = new Set<string>();
  const flows = await loadFlowsForMonths(userId, q.from, q.to, ctx, missing, now);

  const acc = new Map<string, { month: YearMonth; kind: "INCOME" | "EXPENSE"; categoryId: string | null; category: string; amount: Money }>();
  for (const r of flows) {
    const month = r.date.slice(0, 7) as YearMonth;
    const key = `${month}|${r.type}|${r.categoryId ?? "none"}`;
    const cur = acc.get(key) ?? { month, kind: r.type, categoryId: r.categoryId, category: r.category ?? "Tanpa kategori", amount: ZERO };
    cur.amount = r.type === "INCOME" ? cur.amount.plus(r.value) : cur.amount.minus(r.value);
    acc.set(key, cur);
  }
  const rows = [...acc.values()]
    .filter((r) => !r.amount.isZero())
    .sort((a, b) => a.month.localeCompare(b.month) || a.kind.localeCompare(b.kind) || b.amount.comparedTo(a.amount) || a.category.localeCompare(b.category))
    .map((r) => ({ ...r, amount: toApiString(r.amount) }));
  return { baseCurrency: ctx.baseCurrency, rows, missingRates: [...missing].sort() };
}
