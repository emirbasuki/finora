/**
 * Kalkulasi analitik murni (tanpa DB), sehingga mudah diuji dengan angka tangan.
 * Rumus mengikuti analytics.formulas.ts. Uang = Decimal; keluaran API = string (lihat analytics.types.ts).
 */
import {
  addMonthsKey,
  addYears,
  comparablePrevious,
  compareDates,
  endOfMonth,
  monthKey,
  monthRange,
  monthStart,
  startOfYear,
  type DateOnly,
  type DateRange,
  type YearMonth,
} from "@/lib/dates";
import { Decimal, money, safeRatio, toApiString, ZERO, type Money } from "@/lib/money";
import { emergencyFundThresholds, HEALTH_WINDOW_MONTHS, METRIC_DEFINITIONS } from "./analytics.formulas";
import type {
  CategoryComparison,
  ConvertedFlow,
  FlowKind,
  FlowTotals,
  HealthMetric,
  HealthWindow,
  MetricDelta,
  MetricInput,
  MetricStatus,
  MonthFlow,
  PeriodComparison,
  YearTable,
} from "./analytics.types";

// ---------------------------------------------------------------------------
// Format angka
// ---------------------------------------------------------------------------

export const RATIO_DECIMALS = 6;
export const MONTHS_DECIMALS = 2;

/** Rasio sebagai string 6 desimal ("0.300000"). */
export function ratioString(r: Money): string {
  return r.toDecimalPlaces(RATIO_DECIMALS, Decimal.ROUND_HALF_UP).toFixed(RATIO_DECIMALS);
}

/** Jumlah bulan sebagai string 2 desimal ("4.50"). */
export function monthsString(v: Money): string {
  return v.toDecimalPlaces(MONTHS_DECIMALS, Decimal.ROUND_HALF_UP).toFixed(MONTHS_DECIMALS);
}

// ---------------------------------------------------------------------------
// Jendela
// ---------------------------------------------------------------------------

/**
 * Bulan selesai terakhir <= bulan referensi: bulan referensi sendiri bila sudah lewat seluruhnya
 * (akhirnya sebelum hari ini), selain itu bulan sebelumnya.
 */
export function lastFullMonthOf(month: YearMonth, now: DateOnly): YearMonth {
  return compareDates(monthRange(month).end, now) < 0 ? month : addMonthsKey(month, -1);
}

/**
 * Jendela W = 3 bulan kalender penuh yang berakhir di bulan selesai terakhir.
 * `firstMonth` = bulan transaksi pertama user (null = belum ada); n = jumlah bulan di W yang >= bulan itu.
 */
export function windowFor(month: YearMonth, now: DateOnly, firstMonth: YearMonth | null): HealthWindow {
  const last = lastFullMonthOf(month, now);
  const months: YearMonth[] = [];
  for (let i = HEALTH_WINDOW_MONTHS - 1; i >= 0; i--) months.push(addMonthsKey(last, -i));
  return {
    months,
    start: monthStart(months[0]!),
    end: monthRange(last).end,
    n: firstMonth ? months.filter((m) => m >= firstMonth).length : 0,
    lastFullMonth: last,
  };
}

// ---------------------------------------------------------------------------
// Total arus kas
// ---------------------------------------------------------------------------

export type RawTotals = { income: Money; expense: Money };

/** Pemasukan = Σ INCOME; pengeluaran = −Σ EXPENSE (refund otomatis mengurangi); transfer & penyesuaian tidak ada di sini. */
export function sumFlows(rows: ConvertedFlow[], range: DateRange): RawTotals {
  let income = ZERO;
  let expense = ZERO;
  for (const r of rows) {
    if (r.date < range.start || r.date > range.end) continue;
    if (r.type === "INCOME") income = income.plus(r.value);
    else expense = expense.minus(r.value);
  }
  return { income, expense };
}

/** Saving rate = (pemasukan − pengeluaran) ÷ pemasukan; null bila pemasukan <= 0. Boleh negatif. */
export function savingRateOf(t: RawTotals): Money | null {
  return t.income.greaterThan(0) ? safeRatio(t.income.minus(t.expense), t.income) : null;
}

export function toFlowTotals(t: RawTotals): FlowTotals {
  const rate = savingRateOf(t);
  return {
    income: toApiString(t.income),
    expense: toApiString(t.expense),
    net: toApiString(t.income.minus(t.expense)),
    savingRate: rate ? ratioString(rate) : null,
  };
}

/** Total per bulan (kunci "YYYY-MM") dalam satu sapuan; bulan tanpa data bernilai 0. */
export function monthlyTotals(rows: ConvertedFlow[], months: YearMonth[]): Map<YearMonth, RawTotals> {
  const acc = new Map<YearMonth, RawTotals>(months.map((m) => [m, { income: ZERO, expense: ZERO }]));
  for (const r of rows) {
    const slot = acc.get(r.date.slice(0, 7) as YearMonth);
    if (!slot) continue;
    if (r.type === "INCOME") slot.income = slot.income.plus(r.value);
    else slot.expense = slot.expense.minus(r.value);
  }
  return acc;
}

// ---------------------------------------------------------------------------
// Perbandingan periode (MoM, YoY, YTD)
// ---------------------------------------------------------------------------

/** change = (cur − prev) ÷ |prev|; null bila prev = 0. */
export function moneyDelta(current: Money, previous: Money): MetricDelta {
  const diff = current.minus(previous);
  const change = previous.isZero() ? null : ratioString(diff.dividedBy(previous.abs()));
  return { current: toApiString(current), previous: toApiString(previous), diff: toApiString(diff), change };
}

/** Selisih dua rasio (poin rasio). `change` selalu null. */
export function ratioDelta(current: Money | null, previous: Money | null): MetricDelta {
  return {
    current: current ? ratioString(current) : null,
    previous: previous ? ratioString(previous) : null,
    diff: current && previous ? ratioString(current.minus(previous)) : null,
    change: null,
  };
}

export type ComparisonRanges = {
  mom: { current: DateRange; previous: DateRange; truncated: boolean };
  yoy: { current: DateRange; previous: DateRange; truncated: boolean };
  ytd: { current: DateRange; previous: DateRange; truncated: boolean };
};

/**
 * Rentang perbandingan untuk bulan referensi R. Bila R = bulan ini (belum selesai), periode pembanding
 * dipotong ke jumlah hari yang sama (comparablePrevious), mis. 1–13 Des vs 1–13 Nov.
 */
export function comparisonRanges(month: YearMonth, now: DateOnly): ComparisonRanges {
  const cur = monthRange(month);
  const running = monthKey(now) === month;
  // Bulan berjalan: sisi "sekarang" juga berhenti di hari ini, agar kedua sisi sama panjang
  // (transaksi bertanggal masa depan di bulan ini tidak ikut terhitung di satu sisi saja).
  const curShown: DateRange = running ? { start: cur.start, end: now } : cur;
  const wrap = (previous: DateRange) => {
    const p = comparablePrevious(cur, previous, now);
    return { current: curShown, previous: p.range, truncated: p.truncated };
  };
  const ytdEnd = running ? now : cur.end;
  const ytdCurrent = { start: startOfYear(cur.start), end: ytdEnd };
  const prevMonthEnd = monthRange(addMonthsKey(month, -12)).end;
  const ytdPrevEnd = running ? addYears(now, -1) : prevMonthEnd;
  return {
    mom: wrap(monthRange(addMonthsKey(month, -1))),
    yoy: wrap(monthRange(addMonthsKey(month, -12))),
    ytd: {
      current: ytdCurrent,
      previous: { start: startOfYear(addYears(cur.start, -1)), end: ytdPrevEnd },
      truncated: running && compareDates(ytdPrevEnd, endOfMonth(ytdPrevEnd)) < 0,
    },
  };
}

export function comparePeriods(
  kind: PeriodComparison["kind"],
  r: { current: DateRange; previous: DateRange; truncated: boolean },
  rows: ConvertedFlow[],
): PeriodComparison {
  const cur = sumFlows(rows, r.current);
  const prev = sumFlows(rows, r.previous);
  return {
    kind,
    currentRange: r.current,
    previousRange: r.previous,
    truncated: r.truncated,
    current: toFlowTotals(cur),
    previous: toFlowTotals(prev),
    income: moneyDelta(cur.income, prev.income),
    expense: moneyDelta(cur.expense, prev.expense),
    net: moneyDelta(cur.income.minus(cur.expense), prev.income.minus(prev.expense)),
    savingRate: ratioDelta(savingRateOf(cur), savingRateOf(prev)),
  };
}

// ---------------------------------------------------------------------------
// Kategori
// ---------------------------------------------------------------------------

export type CategoryTotal = { kind: FlowKind; categoryId: string | null; name: string; amount: Money };

export function categoryKey(kind: FlowKind, categoryId: string | null): string {
  return `${kind}:${categoryId ?? "none"}`;
}

/** Total per kategori induk dalam rentang: pemasukan = Σ nilai, pengeluaran = −Σ nilai (refund mengurangi). */
export function categoryTotals(rows: ConvertedFlow[], range: DateRange): Map<string, CategoryTotal> {
  const out = new Map<string, CategoryTotal>();
  for (const r of rows) {
    if (r.date < range.start || r.date > range.end) continue;
    const key = categoryKey(r.type, r.categoryId);
    const cur = out.get(key) ?? { kind: r.type, categoryId: r.categoryId, name: r.category ?? "Tanpa kategori", amount: ZERO };
    cur.amount = r.type === "INCOME" ? cur.amount.plus(r.value) : cur.amount.minus(r.value);
    out.set(key, cur);
  }
  return out;
}

/**
 * Gabungan tiga periode per kategori; kategori yang hanya ada di satu sisi muncul dengan 0.
 * Kategori tanpa angka di ketiga periode dibuang. Urut |selisih MoM| terbesar.
 */
export function compareCategories(
  current: Map<string, CategoryTotal>,
  previous: Map<string, CategoryTotal>,
  lastYear: Map<string, CategoryTotal>,
): CategoryComparison[] {
  const keys = new Set([...current.keys(), ...previous.keys(), ...lastYear.keys()]);
  const rows: { row: CategoryComparison; abs: Money }[] = [];
  for (const key of keys) {
    const c = current.get(key);
    const p = previous.get(key);
    const y = lastYear.get(key);
    const base = c ?? p ?? y!;
    const cur = c?.amount ?? ZERO;
    const prev = p?.amount ?? ZERO;
    const ly = y?.amount ?? ZERO;
    if (cur.isZero() && prev.isZero() && ly.isZero()) continue;
    const diff = cur.minus(prev);
    rows.push({
      abs: diff.abs(),
      row: {
        categoryId: base.categoryId,
        name: base.name,
        kind: base.kind,
        current: toApiString(cur),
        previous: toApiString(prev),
        sameMonthLastYear: toApiString(ly),
        diffMoM: toApiString(diff),
        changeMoM: prev.isZero() ? null : ratioString(diff.dividedBy(prev.abs())),
        changeYoY: ly.isZero() ? null : ratioString(cur.minus(ly).dividedBy(ly.abs())),
      },
    });
  }
  return rows
    .sort((a, b) => b.abs.comparedTo(a.abs) || a.row.kind.localeCompare(b.row.kind) || a.row.name.localeCompare(b.row.name))
    .map((r) => r.row);
}

// ---------------------------------------------------------------------------
// Tabel tahunan
// ---------------------------------------------------------------------------

export function buildYearTable(rows: ConvertedFlow[], year: number): YearTable {
  const months: YearMonth[] = Array.from({ length: 12 }, (_, i) => `${String(year).padStart(4, "0")}-${String(i + 1).padStart(2, "0")}` as YearMonth);
  const totals = monthlyTotals(rows, months);
  let income = ZERO;
  let expense = ZERO;
  const list: MonthFlow[] = months.map((m) => {
    const t = totals.get(m)!;
    income = income.plus(t.income);
    expense = expense.plus(t.expense);
    return { month: m, ...toFlowTotals(t) };
  });
  return { year, months: list, total: toFlowTotals({ income, expense }) };
}

// ---------------------------------------------------------------------------
// Metrik kesehatan keuangan
// ---------------------------------------------------------------------------

export function savingRateStatus(rate: Money): MetricStatus {
  const r = rate.toDecimalPlaces(RATIO_DECIMALS, Decimal.ROUND_HALF_UP);
  return r.gte("0.2") ? "good" : r.gte("0.1") ? "fair" : "attention";
}

export function emergencyFundStatus(months: Money, targetMonths: number): MetricStatus {
  const v = months.toDecimalPlaces(MONTHS_DECIMALS, Decimal.ROUND_HALF_UP);
  return v.gte(targetMonths) ? "good" : v.gte(money(targetMonths).dividedBy(2)) ? "fair" : "attention";
}

export function debtToAssetStatus(ratio: Money): MetricStatus {
  const r = ratio.toDecimalPlaces(RATIO_DECIMALS, Decimal.ROUND_HALF_UP);
  return r.lte("0.3") ? "good" : r.lte("0.5") ? "fair" : "attention";
}

export function debtServiceStatus(ratio: Money): MetricStatus {
  const r = ratio.toDecimalPlaces(RATIO_DECIMALS, Decimal.ROUND_HALF_UP);
  return r.lte("0.3") ? "good" : r.lte("0.4") ? "fair" : "attention";
}

export type HealthInput = {
  /** Jumlah bulan berdata di jendela (0..3). */
  n: number;
  /** Pemasukan dan pengeluaran jendela (mata uang dasar). */
  income: Money;
  expense: Money;
  /** Posisi pada asOf. */
  liquid: Money;
  assets: Money;
  liabilities: Money;
  investment: Money;
  /** Σ pokok + bunga pembayaran utang PAYABLE dalam jendela. */
  debtPaid: Money;
  targetMonths: number;
};

const money_ = (label: string, v: Money): MetricInput => ({ label, value: toApiString(v), kind: "money" });
const months_ = (label: string, v: Money): MetricInput => ({ label, value: monthsString(v), kind: "months" });
const count_ = (label: string, v: number): MetricInput => ({ label, value: String(v), kind: "count" });

function metric(key: keyof typeof METRIC_DEFINITIONS, p: Partial<HealthMetric> & Pick<HealthMetric, "value" | "status" | "inputs">): HealthMetric {
  const def = METRIC_DEFINITIONS[key];
  return { key, label: def.label, unit: def.unit, formula: def.formula, thresholds: def.thresholds, note: null, ...p };
}

/** Lima metrik (§2 rencana Tahap 9), urutan tetap. Tanpa skor gabungan. */
export function buildHealthMetrics(i: HealthInput): HealthMetric[] {
  const net = i.income.minus(i.expense);
  const nText = i.n > 0 ? `Berdasarkan ${i.n} bulan.` : "Belum ada transaksi pada 3 bulan penuh terakhir.";

  // 1. Saving rate
  const sr = savingRateOf({ income: i.income, expense: i.expense });
  const savingRate = metric("savingRate", {
    value: sr ? ratioString(sr) : null,
    status: sr ? savingRateStatus(sr) : "na",
    inputs: [money_("Pemasukan", i.income), money_("Pengeluaran", i.expense), money_("Arus kas bersih", net), count_("Jumlah bulan", i.n)],
    note: sr ? (net.isNegative() ? `Negatif: pengeluaran melebihi pemasukan. ${nText}` : nText) : `Pemasukan 0: tidak dapat dihitung. ${nText}`,
  });

  // 2. Dana darurat (bulan)
  const avg = i.n > 0 ? i.expense.dividedBy(i.n) : ZERO;
  const target = money(i.targetMonths);
  const liquidPos = Decimal.max(ZERO, i.liquid);
  const efValue = avg.greaterThan(0) ? liquidPos.dividedBy(avg) : null;
  const shortfall = Decimal.max(ZERO, target.times(avg).minus(i.liquid));
  const emergencyFund = metric("emergencyFund", {
    value: efValue ? monthsString(efValue) : null,
    status: efValue ? emergencyFundStatus(efValue, i.targetMonths) : "na",
    thresholds: emergencyFundThresholds(i.targetMonths),
    inputs: [
      money_("Saldo akun likuid", i.liquid),
      money_("Rata-rata pengeluaran per bulan", avg),
      months_("Target (bulan)", target),
      money_("Kekurangan dari target", shortfall),
      count_("Jumlah bulan", i.n),
    ],
    note: efValue ? nText : `Rata-rata pengeluaran 0: tidak dapat dihitung. ${nText}`,
  });

  // 3. Rasio utang terhadap aset
  const assetsPositive = i.assets.greaterThan(0);
  const dta = assetsPositive ? i.liabilities.dividedBy(i.assets) : null;
  let dtaStatus: MetricStatus = "na";
  let dtaNote: string | null = null;
  if (dta) dtaStatus = debtToAssetStatus(dta);
  else if (i.liabilities.greaterThan(0)) {
    dtaStatus = "attention";
    dtaNote = "Aset 0 sementara ada liabilitas.";
  }
  const debtToAsset = metric("debtToAsset", {
    value: dta ? ratioString(dta) : null,
    status: dtaStatus,
    inputs: [money_("Total liabilitas", i.liabilities), money_("Total aset", i.assets)],
    note: dtaNote,
  });

  // 4. Rasio cicilan utang
  const ds = i.income.greaterThan(0) ? i.debtPaid.dividedBy(i.income) : null;
  const debtService = metric("debtService", {
    value: ds ? ratioString(ds) : null,
    status: ds ? debtServiceStatus(ds) : "na",
    inputs: [money_("Pembayaran utang (pokok + bunga)", i.debtPaid), money_("Pemasukan", i.income)],
    note: `${ds ? "" : "Pemasukan 0: tidak dapat dihitung. "}Pembayaran kartu kredit (transfer) tidak termasuk.`,
  });

  // 5. Porsi investasi (informasi)
  const share = assetsPositive ? i.investment.dividedBy(i.assets) : null;
  const investmentShare = metric("investmentShare", {
    value: share ? ratioString(share) : null,
    status: share ? "info" : "na",
    inputs: [money_("Nilai investasi", i.investment), money_("Total aset", i.assets)],
    note: share ? null : "Aset 0: tidak dapat dihitung.",
  });

  return [savingRate, emergencyFund, debtToAsset, debtService, investmentShare];
}
