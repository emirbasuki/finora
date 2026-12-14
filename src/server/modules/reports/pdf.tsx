import "server-only";
import path from "node:path";
import { Document, Font, Page, renderToBuffer, StyleSheet, Text, View } from "@react-pdf/renderer";
import { formatMoney, formatPercent, money } from "@/lib/money";
import { STATUS_LABELS } from "@/server/modules/analytics/analytics.formulas";
import type { MetricDelta, PeriodComparison } from "@/server/modules/analytics/analytics.types";
import {
  dateLabel,
  generatedLabel,
  inputsText,
  metricValueText,
  monthLabel,
  SEVERITY_LABELS,
} from "./reports.format";
import type { ReportData } from "./reports.types";

/**
 * PDF ringkasan satu bulan (A4 portrait) dari ReportData yang sama dengan Excel.
 *
 * Font: Noto Sans (Latin) berlisensi OFL, dibundel di ./fonts (lihat LICENSE-OFL.txt) karena Helvetica
 * bawaan PDF tidak punya glyph - dan tanda matematika. Subset Latin punya - ÷ × tetapi TIDAK punya
 * Σ ≥ ≤ → ≈, jadi simbol itu diganti padanan aman oleh `pdfText` (hanya di PDF; Excel/UI tetap simbol asli).
 */

export const PDF_CONTENT_TYPE = "application/pdf";

const FONT_DIR = path.join(process.cwd(), "src", "server", "modules", "reports", "fonts");
const FAMILY = "Noto Sans";

let fontsReady = false;
function ensureFonts() {
  if (fontsReady) return;
  Font.register({
    family: FAMILY,
    fonts: [
      { src: path.join(FONT_DIR, "noto-sans-latin-400-normal.woff"), fontWeight: 400 },
      { src: path.join(FONT_DIR, "noto-sans-latin-700-normal.woff"), fontWeight: 700 },
    ],
  });
  // Jangan memenggal kata di tengah (angka, rumus).
  Font.registerHyphenationCallback((word) => [word]);
  fontsReady = true;
}

const SUBSTITUTIONS: [RegExp, string][] = [
  [/Σ/g, "Jumlah"],
  [/≥/g, ">="],
  [/≤/g, "<="],
  [/→/g, "->"],
  [/≈/g, "~"],
];

/** Mengganti simbol yang tidak ada di font PDF dengan padanan aman. */
export function pdfText(text: string): string {
  return SUBSTITUTIONS.reduce((acc, [re, rep]) => acc.replace(re, rep), text);
}

const C = {
  ink: "#1f2937",
  muted: "#6b7280",
  line: "#d1d5db",
  head: "#e8eef4",
  bar: "#3b82a6",
  good: "#15803d",
  warn: "#b45309",
  bad: "#b91c1c",
};

const s = StyleSheet.create({
  page: { fontFamily: FAMILY, fontSize: 9, color: C.ink, paddingTop: 36, paddingBottom: 44, paddingHorizontal: 36, lineHeight: 1.35 },
  // lineHeight eksplisit: nilai halaman (dihitung dari 9pt) terwarisi dan membuat judul 18pt menumpuk baris berikutnya.
  title: { fontSize: 18, fontWeight: 700, lineHeight: 1.3, marginBottom: 2 },
  subtitle: { color: C.muted, marginTop: 2 },
  section: { marginTop: 14 },
  h2: { fontSize: 11, fontWeight: 700, marginBottom: 5, paddingBottom: 2, borderBottomWidth: 1, borderBottomColor: C.line },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: C.line, paddingVertical: 2.5 },
  headRow: { flexDirection: "row", backgroundColor: C.head, paddingVertical: 3, fontWeight: 700 },
  cell: { flex: 1, paddingHorizontal: 3 },
  cellWide: { flex: 1.6, paddingHorizontal: 3 },
  right: { textAlign: "right" },
  bold: { fontWeight: 700 },
  muted: { color: C.muted },
  small: { fontSize: 8, color: C.muted },
  block: { marginBottom: 7 },
  barTrack: { height: 5, backgroundColor: C.head, marginTop: 1.5 },
  footer: { position: "absolute", bottom: 20, left: 36, right: 36, fontSize: 8, color: C.muted, flexDirection: "row", justifyContent: "space-between" },
});

function Table({ head, rows, wideFirst = true }: { head: string[]; rows: string[][]; wideFirst?: boolean }) {
  return (
    <View>
      <View style={s.headRow}>
        {head.map((h, i) => (
          <Text key={i} style={[i === 0 && wideFirst ? s.cellWide : s.cell, i > 0 ? s.right : {}]}>
            {pdfText(h)}
          </Text>
        ))}
      </View>
      {rows.map((r, ri) => (
        <View key={ri} style={s.row} wrap={false}>
          {r.map((c, i) => (
            <Text key={i} style={[i === 0 && wideFirst ? s.cellWide : s.cell, i > 0 ? s.right : {}]}>
              {pdfText(c)}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

function signedMoney(value: string | null, currency: string): string {
  if (value === null) return "-";
  const v = money(value);
  return `${v.gt(0) ? "+" : ""}${formatMoney(v, { currency })}`;
}

function changeText(d: MetricDelta): string {
  if (d.change === null) return "-";
  const v = money(d.change);
  return `${v.gt(0) ? "+" : ""}${formatPercent(v)}`;
}

function comparisonRows(c: PeriodComparison, currency: string): string[][] {
  const rows: [string, MetricDelta][] = [
    ["Pemasukan", c.income],
    ["Pengeluaran", c.expense],
    ["Arus kas bersih", c.net],
  ];
  const out = rows.map(([label, d]) => [
    label,
    d.current === null ? "-" : formatMoney(d.current, { currency }),
    d.previous === null ? "-" : formatMoney(d.previous, { currency }),
    signedMoney(d.diff, currency),
    changeText(d),
  ]);
  const sr = c.savingRate;
  out.push([
    "Saving rate",
    sr.current === null ? "-" : formatPercent(sr.current),
    sr.previous === null ? "-" : formatPercent(sr.previous),
    sr.diff === null ? "-" : `${money(sr.diff).gt(0) ? "+" : ""}${formatPercent(sr.diff)}`,
    "-",
  ]);
  return out;
}

function statusColor(status: string): string {
  if (status === "good") return C.good;
  if (status === "fair") return C.warn;
  if (status === "attention") return C.bad;
  return C.muted;
}

function ReportDocument({ data }: { data: ReportData }) {
  const a = data.analytics;
  const base = data.baseCurrency;
  const w = a.wealth;
  const expenses = a.categories
    .filter((c) => c.kind === "EXPENSE" && money(c.current).gt(0))
    .sort((x, y) => money(y.current).comparedTo(money(x.current)))
    .slice(0, 10);
  const maxExpense = expenses[0] ? money(expenses[0].current) : money(0);
  const nwRows = data.netWorth.slice(-12);
  const money0 = (v: string) => formatMoney(v, { currency: base });

  return (
    <Document title={pdfText(`Laporan Keuangan ${monthLabel(a.month)}`)} author="Finora" creator="Finora" producer="Finora">
      <Page size="A4" style={s.page}>
        <View>
          <Text style={s.title}>{pdfText(`Laporan Keuangan ${monthLabel(a.month)}`)}</Text>
          <Text style={s.subtitle}>
            {pdfText(`Mata uang dasar ${base} | Dibuat ${generatedLabel(data.generatedAt)} | Posisi kekayaan per ${dateLabel(a.asOf)}`)}
          </Text>
          {a.running ? <Text style={s.small}>Bulan ini belum selesai; perbandingan dipotong ke jumlah hari yang sama.</Text> : null}
          {data.missingRates.length > 0 ? (
            <Text style={[s.small, { color: C.warn }]}>
              {pdfText(`Mata uang tanpa kurs tidak ikut dihitung: ${data.missingRates.join(", ")}.`)}
            </Text>
          ) : null}
        </View>

        <View style={s.section} wrap={false}>
          <Text style={s.h2}>Kekayaan</Text>
          <Table
            head={["Komponen", `Nilai (${base})`]}
            rows={[
              ["Total aset", money0(w.totalAssets)],
              ["Total liabilitas", money0(w.totalLiabilities)],
              ["Net worth", money0(w.netWorth)],
              ["Nilai portofolio investasi", money0(w.portfolioValue)],
              ["Utang (hutang saya)", money0(w.debtPayable)],
              ["Piutang", money0(w.debtReceivable)],
            ]}
          />
        </View>

        <View style={s.section}>
          <Text style={s.h2}>{pdfText(`Arus kas ${monthLabel(a.month)}`)}</Text>
          <Text style={[s.bold, s.block]}>Dibanding bulan sebelumnya</Text>
          <Table head={["", "Bulan ini", "Bulan lalu", "Selisih", "Perubahan"]} rows={comparisonRows(a.mom, base)} />
          <Text style={[s.bold, { marginTop: 8, marginBottom: 7 }]}>Dibanding bulan yang sama tahun lalu</Text>
          <Table head={["", "Bulan ini", "Tahun lalu", "Selisih", "Perubahan"]} rows={comparisonRows(a.yoy, base)} />
        </View>

        <View style={s.section}>
          <Text style={s.h2}>{pdfText(`Metrik kesehatan keuangan (berdasarkan ${a.window.n} bulan)`)}</Text>
          {a.health.map((m) => (
            <View key={m.key} style={s.block} wrap={false}>
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <Text style={s.bold}>{pdfText(m.label)}</Text>
                <Text style={[s.bold, { color: statusColor(m.status) }]}>
                  {pdfText(`${metricValueText(m)} - ${STATUS_LABELS[m.status]}`)}
                </Text>
              </View>
              <Text style={s.muted}>{pdfText(`Rumus: ${m.formula}`)}</Text>
              {m.inputs.length > 0 ? <Text style={s.muted}>{pdfText(`Input: ${inputsText(m, base)}`)}</Text> : null}
              {m.thresholds ? <Text style={s.muted}>{pdfText(`Ambang: ${m.thresholds}`)}</Text> : null}
              {m.note ? <Text style={s.muted}>{pdfText(m.note)}</Text> : null}
            </View>
          ))}
        </View>

        <View style={s.section}>
          <Text style={s.h2}>Pengeluaran per kategori (10 teratas)</Text>
          {expenses.length === 0 ? (
            <Text style={s.muted}>Belum ada pengeluaran pada bulan ini.</Text>
          ) : (
            expenses.map((c) => {
              const pct = maxExpense.gt(0) ? money(c.current).dividedBy(maxExpense).times(100).toNumber() : 0;
              return (
                <View key={`${c.categoryId ?? "none"}`} style={{ marginBottom: 4 }} wrap={false}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                    <Text>{pdfText(c.name)}</Text>
                    <Text>{pdfText(`${money0(c.current)} (${signedMoney(c.diffMoM, base)} vs bulan lalu)`)}</Text>
                  </View>
                  <View style={s.barTrack}>
                    <View style={{ height: 5, width: `${Math.max(pct, 1)}%`, backgroundColor: C.bar }} />
                  </View>
                </View>
              );
            })
          )}
        </View>

        <View style={s.section}>
          <Text style={s.h2}>Net worth 12 bulan terakhir</Text>
          {nwRows.length === 0 ? (
            <Text style={s.muted}>Belum ada data kekayaan.</Text>
          ) : (
            <Table
              head={["Tanggal", "Aset", "Liabilitas", "Net worth"]}
              rows={nwRows.map((p) => [dateLabel(p.date), money0(p.assets), money0(p.liabilities), money0(p.netWorth)])}
            />
          )}
        </View>

        <View style={s.section}>
          <Text style={s.h2}>Insight</Text>
          {a.insights.length === 0 ? (
            <Text style={s.muted}>Tidak ada insight untuk bulan ini.</Text>
          ) : (
            a.insights.map((i) => (
              <View key={i.key} style={s.block} wrap={false}>
                <Text style={s.bold}>{pdfText(`${SEVERITY_LABELS[i.severity]}: ${i.title}`)}</Text>
                <Text>{pdfText(i.body)}</Text>
                {i.formula ? <Text style={s.muted}>{pdfText(`Rumus: ${i.formula}`)}</Text> : null}
              </View>
            ))
          )}
        </View>

        <View style={s.footer} fixed>
          <Text>Finora</Text>
          <Text render={({ pageNumber, totalPages }) => `Halaman ${pageNumber} dari ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

/** Membuat PDF ringkasan satu bulan (`data.analytics.month`). */
export async function buildReportPdf(data: ReportData): Promise<Uint8Array> {
  ensureFonts();
  const buffer = await renderToBuffer(<ReportDocument data={data} />);
  return new Uint8Array(buffer);
}
