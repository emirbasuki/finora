"use client";

import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { bucketLabel } from "@/lib/chart-labels";
import { formatMoney } from "@/lib/money";
import type { FlowPoint, Granularity, NetWorthPoint } from "@/server/modules/dashboard/dashboard.types";

const compact = new Intl.NumberFormat("id-ID", { notation: "compact", maximumFractionDigits: 1 });
const axisMoney = (v: number) => compact.format(v);

type TooltipRow = { name?: string | number; value?: unknown; color?: string; dataKey?: unknown; payload?: unknown };

/** Setiap titik data membawa `<key>Raw` (string uang dari API) di samping angka untuk digambar. */
function rawValue(p: TooltipRow, key: string): string {
  const raw = (p.payload as Record<string, unknown> | undefined)?.[`${key}Raw`];
  return typeof raw === "string" ? raw : "0";
}

/** Tooltip: label bucket + nilai rupiah tiap seri, dengan penanda warna di samping teks. */
function MoneyTooltip({
  active,
  payload,
  title,
  labels,
  currency,
}: {
  active?: boolean;
  payload?: readonly TooltipRow[];
  /** Dipanggil hanya saat tooltip aktif: label bisa kosong ketika tidak ada titik yang di-hover. */
  title: () => string;
  labels: Record<string, string>;
  currency: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="grid min-w-36 gap-1.5 rounded-lg border bg-background px-2.5 py-1.5 text-xs shadow-xl">
      <p className="font-medium">{title()}</p>
      {payload.map((p) => {
        const key = String(p.dataKey);
        return (
          <div key={key} className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span aria-hidden className="size-2.5 rounded-[2px]" style={{ background: p.color }} />
              {labels[key] ?? key}
            </span>
            <span className="font-mono font-medium tabular-nums text-foreground">
              {/* Nilai persis dari string API (bukan number grafik) agar pecahan & presisi aman. */}
              {formatMoney(rawValue(p, key), { currency })}
            </span>
          </div>
        );
      })}
    </div>
  );
}

const incomeExpenseConfig = {
  income: { label: "Pemasukan", color: "var(--chart-1)" },
  expense: { label: "Pengeluaran", color: "var(--chart-2)" },
} satisfies ChartConfig;

export function IncomeExpenseChart({
  points,
  granularity,
  currency,
}: {
  points: FlowPoint[];
  granularity: Granularity;
  currency: string;
}) {
  const data = points.map((p) => ({
    bucket: p.bucket,
    income: Number(p.income),
    expense: Number(p.expense),
    incomeRaw: p.income,
    expenseRaw: p.expense,
  }));
  return (
    <ChartContainer config={incomeExpenseConfig} className="aspect-auto h-64 w-full">
      <BarChart data={data} margin={{ left: 4, right: 4, top: 8 }} barGap={2}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="bucket"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          minTickGap={16}
          tickFormatter={(v: string) => bucketLabel(v, granularity)}
        />
        <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={axisMoney} />
        {/* Garis nol: pengeluaran bisa negatif bila refund lebih besar dari belanja. */}
        <ReferenceLine y={0} stroke="var(--border)" />
        <ChartTooltip
          cursor={{ fillOpacity: 0.4 }}
          content={({ active, payload, label }) => (
            <MoneyTooltip
              active={active}
              payload={payload as readonly TooltipRow[]}
              title={() => bucketLabel(String(label), granularity, true)}
              currency={currency}
              labels={{ income: "Pemasukan", expense: "Pengeluaran" }}
            />
          )}
        />
        {/* Urutan legenda = urutan batang (default Recharts mengurutkan alfabetis). */}
        <ChartLegend content={<ChartLegendContent />} itemSorter={(item) => (item.dataKey === "income" ? 0 : 1)} />
        <Bar dataKey="income" fill="var(--color-income)" radius={[4, 4, 0, 0]} maxBarSize={28} />
        <Bar dataKey="expense" fill="var(--color-expense)" radius={[4, 4, 0, 0]} maxBarSize={28} />
      </BarChart>
    </ChartContainer>
  );
}

const cashFlowConfig = {
  net: { label: "Arus kas bersih", color: "var(--chart-1)" },
} satisfies ChartConfig;

/** Arus kas bersih per bulan: biru = surplus, merah = defisit (ditambah tanda di tooltip & tabel). */
export function CashFlowChart({ points, currency }: { points: FlowPoint[]; currency: string }) {
  const data = points.map((p) => ({ bucket: p.bucket, net: Number(p.net), netRaw: p.net }));
  return (
    <ChartContainer config={cashFlowConfig} className="aspect-auto h-56 w-full">
      <BarChart data={data} margin={{ left: 4, right: 4, top: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="bucket"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          tickFormatter={(v: string) => bucketLabel(v, "month")}
        />
        <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={axisMoney} />
        <ReferenceLine y={0} stroke="var(--border)" />
        <ChartTooltip
          cursor={{ fillOpacity: 0.4 }}
          content={({ active, payload, label }) => (
            <MoneyTooltip
              active={active}
              payload={payload as readonly TooltipRow[]}
              title={() => bucketLabel(String(label), "month", true)}
              currency={currency}
              labels={{ net: "Arus kas bersih" }}
            />
          )}
        />
        <Bar dataKey="net" radius={4} maxBarSize={32}>
          {data.map((d) => (
            <Cell key={d.bucket} fill={d.net < 0 ? "var(--chart-5)" : "var(--chart-1)"} />
          ))}
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}

const netWorthConfig = {
  netWorth: { label: "Net worth", color: "var(--chart-1)" },
} satisfies ChartConfig;

export function NetWorthChart({ points, currency }: { points: NetWorthPoint[]; currency: string }) {
  const data = points.map((p) => ({ date: p.date, netWorth: Number(p.netWorth), netWorthRaw: p.netWorth }));
  return (
    <ChartContainer config={netWorthConfig} className="aspect-auto h-56 w-full">
      <LineChart data={data} margin={{ left: 4, right: 12, top: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="date"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          tickFormatter={(v: string) => bucketLabel(v, "month")}
        />
        <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={axisMoney} domain={["auto", "auto"]} />
        <ChartTooltip
          content={({ active, payload, label }) => (
            <MoneyTooltip
              active={active}
              payload={payload as readonly TooltipRow[]}
              title={() =>
                new Intl.DateTimeFormat("id-ID", { dateStyle: "long", timeZone: "UTC" }).format(
                  new Date(`${String(label)}T00:00:00Z`),
                )
              }
              currency={currency}
              labels={{ netWorth: "Net worth" }}
            />
          )}
        />
        <Line
          dataKey="netWorth"
          type="linear"
          stroke="var(--color-netWorth)"
          strokeWidth={2}
          dot={{ r: 3, strokeWidth: 2 }}
          activeDot={{ r: 5 }}
        />
      </LineChart>
    </ChartContainer>
  );
}

