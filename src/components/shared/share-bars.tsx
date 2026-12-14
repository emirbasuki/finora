import Link from "next/link";
import { MoneyText } from "@/components/shared/money-text";
import { formatPercent } from "@/lib/money";

export type ShareBarItem = {
  key: string;
  name: string;
  /** String uang dari API. */
  amount: string;
  /** Porsi 0..1. */
  share: number;
  href?: string;
};

/** Batang horizontal berperingkat: nama + nominal + persentase selalu terlihat (bukan hanya warna). */
export function ShareBars({ label, items, currency }: { label: string; currency: string; items: ShareBarItem[] }) {
  return (
    <ul aria-label={label} className="space-y-3">
      {items.map((i) => {
        const name = i.href ? (
          <Link href={i.href} className="truncate hover:underline">
            {i.name}
          </Link>
        ) : (
          <span className="truncate">{i.name}</span>
        );
        return (
          <li key={i.key} className="space-y-1">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              {name}
              <span className="shrink-0 tabular-nums">
                <MoneyText value={i.amount} currency={currency} />
                {/* formatPercent menerima string desimal; number pecahan dikirim sebagai string 6 desimal. */}
                <span className="ml-2 inline-block w-12 text-right text-xs text-muted-foreground">
                  {formatPercent(i.share.toFixed(6))}
                </span>
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
              <div className="h-full rounded-full bg-chart-1" style={{ width: `${Math.max(i.share * 100, 1)}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
