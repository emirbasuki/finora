"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PERIOD_LABELS } from "@/lib/dates";
import { cn } from "@/lib/utils";
import type { DashboardPeriod } from "@/server/modules/dashboard/dashboard.schema";

const OPTIONS: DashboardPeriod[] = ["today", "this_week", "this_month", "this_year", "custom"];

type Props = { period: DashboardPeriod; from: string; to: string };

/** Filter periode dashboard. Disimpan di URL agar bisa di-bookmark dan dibagikan. */
export function PeriodFilter({ period, from, to }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();
  const [showCustom, setShowCustom] = useState(period === "custom");
  const [customFrom, setCustomFrom] = useState(from);
  const [customTo, setCustomTo] = useState(to);
  const invalid = Boolean(customFrom && customTo && customFrom > customTo);

  function go(params: Record<string, string>) {
    const qs = new URLSearchParams(params).toString();
    startTransition(() => router.replace(`${pathname}?${qs}`, { scroll: false }));
  }

  return (
    <div className="flex flex-col gap-2 sm:items-end" aria-busy={isPending}>
      <div role="group" aria-label="Periode" className="inline-flex flex-wrap gap-1 rounded-lg bg-muted p-1">
        {OPTIONS.map((p) => {
          const active = p === "custom" ? showCustom : !showCustom && period === p;
          return (
            <button
              key={p}
              type="button"
              aria-pressed={active}
              onClick={() => {
                if (p === "custom") {
                  setShowCustom(true);
                  return;
                }
                setShowCustom(false);
                go({ period: p });
              }}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                active && "bg-background text-foreground shadow-sm",
              )}
            >
              {p === "custom" ? "Khusus" : PERIOD_LABELS[p]}
            </button>
          );
        })}
      </div>
      {showCustom ? (
        <form
          className="flex flex-wrap items-center gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (!invalid && customFrom && customTo) go({ period: "custom", from: customFrom, to: customTo });
          }}
        >
          <Input
            type="date"
            aria-label="Dari tanggal"
            className="w-auto"
            value={customFrom}
            onChange={(e) => setCustomFrom(e.target.value)}
            required
          />
          <span className="text-muted-foreground">s.d.</span>
          <Input
            type="date"
            aria-label="Sampai tanggal"
            className="w-auto"
            value={customTo}
            onChange={(e) => setCustomTo(e.target.value)}
            required
            aria-invalid={invalid}
          />
          <Button type="submit" size="sm" disabled={invalid || !customFrom || !customTo || isPending}>
            Terapkan
          </Button>
          {invalid ? (
            <p role="alert" className="w-full text-xs text-destructive sm:text-right">
              Tanggal akhir harus setelah tanggal mulai.
            </p>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
