"use client";

import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { formatDate, type DateOnly } from "@/lib/dates";
import { formatPrice } from "./investment-types";

const compact = new Intl.NumberFormat("id-ID", { notation: "compact", maximumFractionDigits: 2 });

const config = { price: { label: "Harga", color: "var(--chart-1)" } } satisfies ChartConfig;

type Point = { date: DateOnly; price: string };

/** Riwayat harga manual (terlama ke terbaru). Nilai di tooltip & tabel memakai string asli dari API. */
export function PriceChart({ points, currency }: { points: Point[]; currency: string }) {
  const data = points.map((p) => ({ date: p.date, price: Number(p.price), priceRaw: p.price }));
  return (
    <>
      <ChartContainer config={config} className="aspect-auto h-56 w-full">
        <LineChart data={data} margin={{ left: 4, right: 12, top: 8 }}>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="date"
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            minTickGap={24}
            tickFormatter={(v: string) => formatDate(v as DateOnly)}
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={52}
            tickFormatter={(v: number) => compact.format(v)}
            domain={["auto", "auto"]}
          />
          <ChartTooltip
            content={({ active, payload, label }) => {
              if (!active || !payload || payload.length === 0) return null;
              const raw = (payload[0]?.payload as { priceRaw?: string } | undefined)?.priceRaw;
              return (
                <div className="grid min-w-36 gap-1.5 rounded-lg border bg-background px-2.5 py-1.5 text-xs shadow-xl">
                  <p className="font-medium">{formatDate(String(label) as DateOnly, "id-ID", "long")}</p>
                  <div className="flex items-center justify-between gap-4">
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                      <span aria-hidden className="size-2.5 rounded-[2px]" style={{ background: "var(--chart-1)" }} />
                      Harga
                    </span>
                    <span className="font-mono font-medium tabular-nums text-foreground">
                      {raw ? formatPrice(raw, currency) : "–"}
                    </span>
                  </div>
                </div>
              );
            }}
          />
          <Line
            dataKey="price"
            type="linear"
            stroke="var(--color-price)"
            strokeWidth={2}
            dot={{ r: 3, strokeWidth: 2 }}
            activeDot={{ r: 5 }}
          />
        </LineChart>
      </ChartContainer>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">Lihat sebagai tabel</summary>
        <div className="mt-2 max-h-64 overflow-auto">
          <table className="w-full text-xs">
            <caption className="sr-only">Riwayat harga</caption>
            <thead className="text-muted-foreground">
              <tr className="border-b">
                <th scope="col" className="py-1.5 text-left font-medium">
                  Tanggal
                </th>
                <th scope="col" className="py-1.5 text-right font-medium">
                  Harga
                </th>
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.date} className="border-b last:border-0">
                  <td className="py-1.5">{formatDate(p.date)}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatPrice(p.price, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
