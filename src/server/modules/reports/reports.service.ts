import "server-only";
import {
  addMonthsKey,
  diffInDays,
  isDateOnly,
  monthKey,
  monthRange,
  monthsBetween,
  today as todayFn,
  toDbDate,
  type DateOnly,
  type YearMonth,
} from "@/lib/dates";
import { toApiString, money } from "@/lib/money";
import { db } from "@/server/db";
import { Errors } from "@/server/lib/errors";
import {
  getCategoryMonthly,
  getMonthlySeries,
  type NetWorthHistoryPoint,
} from "@/server/modules/analytics/analytics.service";
import { getNetWorthSeries, loadWealthContext, trimLeadingEmpty, type WealthContext } from "@/server/modules/analytics/net-worth";
import { getAnalyticsWithInsights } from "@/server/modules/insights/insights.service";
import {
  DEFAULT_REPORT_MONTHS,
  TRANSACTIONS_DEFAULT_LIMIT,
  TRANSACTIONS_MAX_DAYS,
  TRANSACTIONS_MAX_LIMIT,
} from "./reports.schema";
import type { ReportData, ReportTransaction, TransactionsPage } from "./reports.types";

type Opts = { now?: DateOnly };

// ---------------------------------------------------------------------------
// Rentang bulan
// ---------------------------------------------------------------------------

/**
 * Menentukan rentang bulan laporan. Default: 12 bulan berakhir di bulan ini.
 * Melanggar batas (awal > akhir, melebihi maksimal, akhir setelah bulan ini) = 400.
 */
export function resolveMonthSpan(
  q: { from?: YearMonth; to?: YearMonth },
  maxMonths: number,
  now: DateOnly = todayFn(),
): { from: YearMonth; to: YearMonth } {
  const current = monthKey(now);
  const to = q.to ?? current;
  if (to > current) throw Errors.badRequest("Bulan akhir tidak boleh melebihi bulan ini.");
  const from = q.from ?? addMonthsKey(to, -(DEFAULT_REPORT_MONTHS - 1));
  if (from > to) throw Errors.badRequest("Bulan awal harus sebelum atau sama dengan bulan akhir.");
  if (monthsBetween(from, to).length > maxMonths) throw Errors.badRequest(`Rentang maksimal ${maxMonths} bulan.`);
  return { from, to };
}

// ---------------------------------------------------------------------------
// Riwayat net worth per rentang bulan (akhir tiap bulan; bulan berjalan = hari ini)
// ---------------------------------------------------------------------------

async function netWorthForMonths(
  userId: string,
  from: YearMonth,
  to: YearMonth,
  ctx: WealthContext,
  now: DateOnly,
): Promise<{ points: NetWorthHistoryPoint[]; missing: string[] }> {
  const points: DateOnly[] = [];
  for (const m of monthsBetween(from, to)) {
    const r = monthRange(m);
    if (r.start > now) continue;
    points.push(r.end > now ? now : r.end);
  }
  const { snapshots, missing } = await getNetWorthSeries(userId, points, ctx);
  return {
    missing,
    points: trimLeadingEmpty(snapshots).map((w) => ({
      date: w.date,
      assets: toApiString(w.assets),
      liabilities: toApiString(w.liabilities),
      netWorth: toApiString(w.assets.minus(w.liabilities)),
      portfolioValue: toApiString(w.portfolio.total),
      debtPayable: toApiString(w.debtPayable),
      debtReceivable: toApiString(w.debtReceivable),
    })),
  };
}

// ---------------------------------------------------------------------------
// Transaksi (keyset pagination)
// ---------------------------------------------------------------------------

type EntryRow = {
  id: string;
  transaction_id: string;
  date: string;
  type: string;
  source: string;
  description: string;
  account: string;
  account_type: string;
  category: string | null;
  parent_category: string | null;
  currency: string;
  amount: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encodeCursor(date: string, id: string): string {
  return Buffer.from(JSON.stringify([date, id]), "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { date: DateOnly; id: string } {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(parsed) && typeof parsed[0] === "string" && typeof parsed[1] === "string") {
      if (isDateOnly(parsed[0]) && UUID_RE.test(parsed[1])) return { date: parsed[0], id: parsed[1] };
    }
  } catch {
    // jatuh ke error di bawah
  }
  throw Errors.badRequest("Cursor tidak valid.");
}

/** Rentang tanggal transaksi. Default: dari awal bulan 11 bulan lalu sampai hari ini; maksimal ±10 tahun (400). */
export function resolveDateSpan(q: { from?: DateOnly; to?: DateOnly }, now: DateOnly = todayFn()) {
  const to = q.to ?? now;
  const from = q.from ?? monthRange(addMonthsKey(monthKey(to), -(DEFAULT_REPORT_MONTHS - 1))).start;
  if (from > to) throw Errors.badRequest("Tanggal awal harus sebelum atau sama dengan tanggal akhir.");
  if (diffInDays(from, to) > TRANSACTIONS_MAX_DAYS) throw Errors.badRequest("Rentang maksimal 10 tahun.");
  return { from, to };
}

/**
 * Satu halaman entry ledger, urut (tanggal, id entry) naik. Kursor memuat posisi terakhir sehingga
 * tidak ada baris ganda atau terlewat, juga untuk banyak entry di tanggal yang sama.
 * Transaksi yang dihapus tidak disertakan. Mata uang tanpa kurs: amountBase = null.
 */
export async function listReportTransactions(
  userId: string,
  q: { from?: DateOnly; to?: DateOnly; cursor?: string; limit?: number } & Opts,
  ctx?: WealthContext,
): Promise<TransactionsPage> {
  const { from, to } = resolveDateSpan(q, q.now);
  const limit = Math.min(Math.max(q.limit ?? TRANSACTIONS_DEFAULT_LIMIT, 1), TRANSACTIONS_MAX_LIMIT);
  const after = q.cursor ? decodeCursor(q.cursor) : null;
  const wealth = ctx ?? (await loadWealthContext(userId));

  const afterDate = after ? toDbDate(after.date) : null;
  const afterId = after?.id ?? null;
  const rows = await db.$queryRaw<EntryRow[]>`
    SELECT e.id::text AS id, t.id::text AS transaction_id,
           to_char(e.transaction_date, 'YYYY-MM-DD') AS date,
           t.type::text AS type, t.source::text AS source, t.description,
           a.name AS account, a.type::text AS account_type, a.currency,
           c.name AS category, p.name AS parent_category,
           e.amount::text AS amount
    FROM transaction_entries e
    JOIN transactions t ON t.id = e.transaction_id
    JOIN accounts a ON a.id = e.account_id
    LEFT JOIN categories c ON c.id = e.category_id
    LEFT JOIN categories p ON p.id = c.parent_id
    WHERE e.user_id = ${userId}::uuid
      AND t.deleted_at IS NULL
      AND e.transaction_date BETWEEN ${toDbDate(from)} AND ${toDbDate(to)}
      AND (${afterId}::uuid IS NULL OR (e.transaction_date, e.id) > (${afterDate}::date, ${afterId}::uuid))
    ORDER BY e.transaction_date, e.id
    LIMIT ${limit + 1}`;

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const items = page.map((r): ReportTransaction => {
    const fx = wealth.rate(r.currency, r.date as DateOnly);
    return {
      entryId: r.id,
      transactionId: r.transaction_id,
      date: r.date as DateOnly,
      type: r.type,
      source: r.source,
      description: r.description,
      account: r.account,
      accountType: r.account_type,
      category: r.category,
      parentCategory: r.parent_category,
      currency: r.currency,
      amount: toApiString(r.amount),
      amountBase: fx ? toApiString(money(r.amount).times(fx)) : null,
    };
  });
  return {
    baseCurrency: wealth.baseCurrency,
    items,
    nextCursor: rows.length > limit && last ? encodeCursor(last.date, last.id) : null,
  };
}

/** Batas jumlah baris sheet Transaksi agar memori dan ukuran file tetap wajar. */
// Workbook dibangun di memori (non-streaming): batas dijaga moderat agar satu export tidak menghabiskan memori server.
export const MAX_EXPORT_TRANSACTIONS = 50_000;

async function allTransactions(userId: string, from: DateOnly, to: DateOnly, ctx: WealthContext): Promise<ReportTransaction[]> {
  const out: ReportTransaction[] = [];
  let cursor: string | undefined;
  do {
    const page = await listReportTransactions(userId, { from, to, cursor, limit: TRANSACTIONS_MAX_LIMIT }, ctx);
    out.push(...page.items);
    if (out.length > MAX_EXPORT_TRANSACTIONS) {
      throw Errors.badRequest(`Transaksi pada rentang ini melebihi ${MAX_EXPORT_TRANSACTIONS} baris; persempit rentang bulan.`);
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return out;
}

// ---------------------------------------------------------------------------
// Data laporan (Excel dan PDF)
// ---------------------------------------------------------------------------

/**
 * Menyusun data laporan dari fungsi analitik yang sama dengan API (angka identik).
 * Ringkasan/metrik/insight untuk bulan `to`; sheet Transaksi hanya bila `includeTransactions`.
 */
export async function buildReportData(
  userId: string,
  q: { from: YearMonth; to: YearMonth; includeTransactions: boolean; includeGoals?: boolean } & Opts,
): Promise<ReportData> {
  const now = q.now ?? todayFn();
  if (q.to > monthKey(now)) throw Errors.badRequest("Bulan akhir tidak boleh melebihi bulan ini.");
  const ctx = await loadWealthContext(userId);

  const [analytics, series, cats, nw, transactions] = await Promise.all([
    getAnalyticsWithInsights(userId, { month: q.to, now, includeGoals: q.includeGoals }),
    getMonthlySeries(userId, { from: q.from, to: q.to, now }),
    getCategoryMonthly(userId, { from: q.from, to: q.to, now }),
    netWorthForMonths(userId, q.from, q.to, ctx, now),
    q.includeTransactions
      ? allTransactions(userId, monthRange(q.from).start, monthRange(q.to).end > now ? now : monthRange(q.to).end, ctx)
      : Promise.resolve(null),
  ]);

  const missing = new Set<string>([...analytics.missingRates, ...series.missingRates, ...cats.missingRates, ...nw.missing]);
  return {
    generatedAt: new Date(),
    baseCurrency: ctx.baseCurrency,
    from: q.from,
    to: q.to,
    analytics,
    monthly: series.rows,
    categories: cats.rows,
    netWorth: nw.points,
    transactions,
    missingRates: [...missing].sort(),
  };
}

