"use client";

import { Bar, BarChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { formatMoney } from "@/lib/money";
import type { YearTable } from "@/server/modules/analytics/analytics.types";

const compact = new Intl.NumberFormat("id-ID", { notation: "compact", maximumFractionDigits: 1 });
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

type TooltipRow = { dataKey?: unknown; color?: string; payload?: unknown };

/** Arus kas bersih per bulan: dua tahun berdampingan (tahun referensi vs tahun sebelumnya). */
export function YearlyNetChart({ current, previous, currency }: { current: YearTable; previous: YearTable; currency: string }) {
  const config = {
    cur: { label: String(current.year), color: "var(--chart-1)" },
    prev: { label: String(previous.year), color: "var(--chart-3)" },
  } satisfies ChartConfig;
  const data = MONTH_SHORT.map((m, i) => ({
    m,
    cur: Number(current.months[i]?.net ?? 0),
    prev: Number(previous.months[i]?.net ?? 0),
    curRaw: current.months[i]?.net ?? "0",
    prevRaw: previous.months[i]?.net ?? "0",
  }));
  return (
    <ChartContainer config={config} className="aspect-auto h-60 w-full">
      <BarChart data={data} margin={{ left: 4, right: 4, top: 8 }} barGap={2}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="m" tickLine={false} axisLine={false} tickMargin={8} interval={0} fontSize={11} />
        <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={(v: number) => compact.format(v)} />
        <ReferenceLine y={0} stroke="var(--border)" />
        <ChartTooltip
          cursor={{ fillOpacity: 0.4 }}
          content={({ active, payload, label }) => {
            if (!active || !payload || payload.length === 0) return null;
            return (
              <div className="grid min-w-36 gap-1.5 rounded-lg border bg-background px-2.5 py-1.5 text-xs shadow-xl">
                <p className="font-medium">{String(label)}</p>
                {(payload as readonly TooltipRow[]).map((p) => {
                  const key = String(p.dataKey);
                  const raw = (p.payload as Record<string, unknown>)[`${key}Raw`];
                  return (
                    <div key={key} className="flex items-center justify-between gap-4">
                      <span className="flex items-center gap-1.5 text-muted-foreground">
                        <span aria-hidden className="size-2.5 rounded-[2px]" style={{ background: p.color }} />
                        {key === "cur" ? current.year : previous.year}
                      </span>
                      <span className="font-mono font-medium tabular-nums text-foreground">
                        {formatMoney(typeof raw === "string" ? raw : "0", { currency })}
                      </span>
                    </div>
                  );
                })}
              </div>
            );
          }}
        />
        <ChartLegend content={<ChartLegendContent />} itemSorter={(item) => (item.dataKey === "cur" ? 0 : 1)} />
        <Bar dataKey="cur" fill="var(--color-cur)" radius={[4, 4, 0, 0]} maxBarSize={20} />
        <Bar dataKey="prev" fill="var(--color-prev)" radius={[4, 4, 0, 0]} maxBarSize={20} />
      </BarChart>
    </ChartContainer>
  );
}
