import "server-only";
import ExcelJS from "exceljs";
import type { DateOnly, YearMonth } from "@/lib/dates";
import { money, ZERO, type Money, type MoneyInput } from "@/lib/money";
import { STATUS_LABELS } from "@/server/modules/analytics/analytics.formulas";
import {
  generatedLabel,
  inputsText,
  kindLabel,
  monthLabel,
  SEVERITY_LABELS,
} from "./reports.format";
import type { ReportData } from "./reports.types";

/**
 * Menyusun file xlsx dari ReportData. Aturan:
 * - angka = number, tanggal = Date UTC, teks selalu string (tidak pernah formula, jadi isi "=..." aman)
 * - IDR tanpa desimal, mata uang lain 2 desimal; rasio disimpan sebagai pecahan berformat persen
 */

export const XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const SHEET_NAMES = {
  summary: "Ringkasan",
  monthly: "Bulanan",
  categories: "Kategori",
  netWorth: "Net worth",
  transactions: "Transaksi",
} as const;

const FMT_PERCENT = "0.0%";
const FMT_DATE = "dd/mm/yyyy";
const FMT_MONTH = "[$-421]mmmm yyyy";
const FMT_MONTHS_COUNT = '0.00 "bulan"';

/** Format angka sesuai mata uang: IDR/JPY/KRW tanpa desimal, lainnya 2 desimal. */
export function moneyFormat(currency: string): string {
  return ["IDR", "JPY", "KRW"].includes(currency) ? "#,##0;-#,##0" : "#,##0.00;-#,##0.00";
}

/**
 * Uang -> number untuk sel Excel. Excel menyimpan double (presisi ~15 digit), cukup untuk nilai
 * sampai triliunan dengan 4 desimal; di luar itu digit terakhir bisa bergeser. Hanya dipakai di sini.
 */
function num(value: MoneyInput): number {
  return money(value).toDecimalPlaces(4).toNumber();
}

/** Rasio (string 6 desimal) -> pecahan. */
function ratio(value: string | null): number | null {
  return value === null ? null : money(value).toDecimalPlaces(6).toNumber();
}

function utcDate(d: DateOnly): Date {
  return new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))));
}

function monthDate(m: YearMonth): Date {
  return utcDate(`${m}-01` as DateOnly);
}

type Align = "left" | "right" | "center";

function styleHeader(ws: ExcelJS.Worksheet, rowNumber: number, columns: number) {
  const row = ws.getRow(rowNumber);
  for (let c = 1; c <= columns; c++) {
    const cell = row.getCell(c);
    cell.font = { bold: true };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EEF4" } };
    cell.border = { bottom: { style: "thin" } };
    cell.alignment = { vertical: "middle", wrapText: true };
  }
}

function dataSheet(wb: ExcelJS.Workbook, name: string, headers: string[], widths: number[]) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  ws.addRow(headers);
  styleHeader(ws, 1, headers.length);
  widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));
  return ws;
}

function finishData(ws: ExcelJS.Worksheet, columns: number) {
  if (ws.rowCount >= 1) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns } };
}

function setCell(row: ExcelJS.Row, col: number, value: ExcelJS.CellValue, numFmt?: string, align?: Align) {
  const cell = row.getCell(col);
  cell.value = value;
  if (numFmt) cell.numFmt = numFmt;
  if (align) cell.alignment = { horizontal: align };
}

// ---------------------------------------------------------------------------
// Sheet
// ---------------------------------------------------------------------------

function buildSummary(wb: ExcelJS.Workbook, data: ReportData) {
  const ws = wb.addWorksheet(SHEET_NAMES.summary);
  const base = data.baseCurrency;
  const fmt = moneyFormat(base);
  [30, 22, 18, 60, 70].forEach((w, i) => (ws.getColumn(i + 1).width = w));

  const title = ws.addRow(["Laporan Keuangan Finora"]);
  title.getCell(1).font = { bold: true, size: 14 };
  const kv = (label: string, value: ExcelJS.CellValue, numFmt?: string) => {
    const row = ws.addRow([label]);
    row.getCell(1).font = { bold: true };
    setCell(row, 2, value, numFmt, "left");
  };
  kv("Periode", `${monthLabel(data.from)} s/d ${monthLabel(data.to)}`);
  kv("Mata uang dasar", base);
  kv("Dibuat (WIB)", generatedLabel(data.generatedAt));
  kv("Posisi kekayaan per", utcDate(data.analytics.asOf), FMT_DATE);
  if (data.missingRates.length > 0) {
    kv(
      "Catatan",
      `Mata uang tanpa kurs tidak ikut dihitung: ${data.missingRates.join(", ")}. Jumlah dalam mata uang dasar untuk transaksinya dikosongkan.`,
    );
  }
  ws.addRow([]);

  // Kekayaan akhir rentang
  const w = data.analytics.wealth;
  const wealthHeader = ws.addRow(["Kekayaan akhir rentang", `Nilai (${base})`]);
  styleHeader(ws, wealthHeader.number, 2);
  for (const [label, value] of [
    ["Total aset", w.totalAssets],
    ["Total liabilitas", w.totalLiabilities],
    ["Net worth", w.netWorth],
    ["Nilai portofolio investasi", w.portfolioValue],
    ["Utang (hutang saya)", w.debtPayable],
    ["Piutang", w.debtReceivable],
  ] as const) {
    const row = ws.addRow([label]);
    setCell(row, 2, num(value), fmt);
  }
  ws.addRow([]);

  // Metrik
  const monthsNote = `Metrik bulan ${monthLabel(data.analytics.month)}, berdasarkan ${data.analytics.window.n} bulan`;
  const metricsTitle = ws.addRow([monthsNote]);
  metricsTitle.getCell(1).font = { bold: true };
  const mh = ws.addRow(["Metrik", "Nilai", "Status", "Rumus", "Input"]);
  styleHeader(ws, mh.number, 5);
  for (const m of data.analytics.health) {
    const row = ws.addRow([m.label]);
    if (m.value === null) setCell(row, 2, null);
    else if (m.unit === "ratio") setCell(row, 2, ratio(m.value), FMT_PERCENT, "right");
    else setCell(row, 2, money(m.value).toNumber(), FMT_MONTHS_COUNT, "right");
    setCell(row, 3, STATUS_LABELS[m.status]);
    setCell(row, 4, m.formula);
    setCell(row, 5, [inputsText(m, base), m.note].filter(Boolean).join(" | "));
    for (const c of [4, 5]) row.getCell(c).alignment = { wrapText: true, vertical: "top" };
  }
  ws.addRow([]);

  // Insight
  const it = ws.addRow(["Insight"]);
  it.getCell(1).font = { bold: true };
  if (data.analytics.insights.length === 0) {
    ws.addRow(["Tidak ada insight untuk bulan ini."]);
  } else {
    const ih = ws.addRow(["Tingkat", "Judul", "", "Isi", "Rumus"]);
    styleHeader(ws, ih.number, 5);
    for (const i of data.analytics.insights) {
      const row = ws.addRow([SEVERITY_LABELS[i.severity], i.title, "", i.body, i.formula ?? ""]);
      for (const c of [4, 5]) row.getCell(c).alignment = { wrapText: true, vertical: "top" };
    }
  }
}

function buildMonthly(wb: ExcelJS.Workbook, data: ReportData) {
  const fmt = moneyFormat(data.baseCurrency);
  const ws = dataSheet(
    wb,
    SHEET_NAMES.monthly,
    ["Bulan", "Pemasukan", "Pengeluaran", "Arus kas bersih", "Saving rate", "Aset", "Liabilitas", "Net worth"],
    [18, 18, 18, 18, 13, 18, 18, 18],
  );
  for (const r of data.monthly) {
    const row = ws.addRow([]);
    setCell(row, 1, monthDate(r.month), FMT_MONTH, "left");
    setCell(row, 2, num(r.income), fmt);
    setCell(row, 3, num(r.expense), fmt);
    setCell(row, 4, num(r.net), fmt);
    setCell(row, 5, ratio(r.savingRate), FMT_PERCENT);
    setCell(row, 6, r.assets === null ? null : num(r.assets), fmt);
    setCell(row, 7, r.liabilities === null ? null : num(r.liabilities), fmt);
    setCell(row, 8, r.netWorth === null ? null : num(r.netWorth), fmt);
  }
  finishData(ws, 8);
}

function buildCategories(wb: ExcelJS.Workbook, data: ReportData, months: YearMonth[]) {
  const fmt = moneyFormat(data.baseCurrency);
  const headers = ["Jenis", "Kategori", ...months.map((m) => monthLabel(m)), "Total"];
  const ws = dataSheet(wb, SHEET_NAMES.categories, headers, [14, 28, ...months.map(() => 16), 18]);
  // Judul kolom bulan sebagai tanggal berformat agar konsisten dengan sheet lain.
  months.forEach((m, i) => setCell(ws.getRow(1), 3 + i, monthDate(m), FMT_MONTH));

  type Acc = { kind: "INCOME" | "EXPENSE"; name: string; byMonth: Map<YearMonth, Money> };
  const groups = new Map<string, Acc>();
  for (const r of data.categories) {
    const key = `${r.kind}|${r.categoryId ?? "none"}`;
    const g = groups.get(key) ?? { kind: r.kind, name: r.category, byMonth: new Map() };
    g.byMonth.set(r.month, (g.byMonth.get(r.month) ?? ZERO).plus(r.amount));
    groups.set(key, g);
  }
  const rows = [...groups.values()].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name),
  );
  for (const g of rows) {
    const row = ws.addRow([]);
    setCell(row, 1, kindLabel(g.kind));
    setCell(row, 2, g.name);
    let total = ZERO;
    months.forEach((m, i) => {
      const v = g.byMonth.get(m) ?? ZERO;
      total = total.plus(v);
      setCell(row, 3 + i, num(v), fmt);
    });
    setCell(row, 3 + months.length, num(total), fmt);
  }
  finishData(ws, headers.length);
}

function buildNetWorth(wb: ExcelJS.Workbook, data: ReportData) {
  const fmt = moneyFormat(data.baseCurrency);
  const ws = dataSheet(
    wb,
    SHEET_NAMES.netWorth,
    ["Tanggal", "Aset", "Liabilitas", "Net worth", "Portofolio", "Utang", "Piutang"],
    [14, 18, 18, 18, 18, 18, 18],
  );
  for (const p of data.netWorth) {
    const row = ws.addRow([]);
    setCell(row, 1, utcDate(p.date), FMT_DATE, "left");
    [p.assets, p.liabilities, p.netWorth, p.portfolioValue, p.debtPayable, p.debtReceivable].forEach((v, i) =>
      setCell(row, 2 + i, num(v), fmt),
    );
  }
  finishData(ws, 7);
}

function buildTransactions(wb: ExcelJS.Workbook, data: ReportData) {
  const base = data.baseCurrency;
  const ws = dataSheet(
    wb,
    SHEET_NAMES.transactions,
    ["Tanggal", "Tipe", "Deskripsi", "Akun", "Kategori", "Induk", "Mata uang", "Jumlah", `Jumlah (${base})`],
    [14, 14, 40, 22, 22, 22, 11, 18, 20],
  );
  for (const t of data.transactions ?? []) {
    const row = ws.addRow([]);
    setCell(row, 1, utcDate(t.date), FMT_DATE, "left");
    setCell(row, 2, t.type);
    setCell(row, 3, t.description); // string biasa: "=..." tetap teks
    setCell(row, 4, t.account);
    setCell(row, 5, t.category);
    setCell(row, 6, t.parentCategory);
    setCell(row, 7, t.currency);
    setCell(row, 8, num(t.amount), moneyFormat(t.currency));
    setCell(row, 9, t.amountBase === null ? null : num(t.amountBase), moneyFormat(base));
  }
  finishData(ws, 9);
}

/** Membuat berkas xlsx. Sheet Transaksi hanya ada bila `data.transactions` tidak null. */
export async function buildReportXlsx(data: ReportData): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Finora";
  wb.created = data.generatedAt;
  wb.modified = data.generatedAt;

  const months = [...new Set(data.monthly.map((r) => r.month))];
  buildSummary(wb, data);
  buildMonthly(wb, data);
  buildCategories(wb, data, months);
  buildNetWorth(wb, data);
  if (data.transactions !== null) buildTransactions(wb, data);

  const buffer = await wb.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

