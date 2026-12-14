import { Check, CircleHelp, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { emergencyFundThresholds, STATUS_LABELS } from "@/server/modules/analytics/analytics.formulas";
import type { HealthMetric, MetricStatus } from "@/server/modules/analytics/analytics.types";
import { formatFact, formatMonths } from "./format";
import { formatPercent } from "@/lib/money";

const STATUS_STYLE: Record<MetricStatus, { icon: LucideIcon; className: string }> = {
  good: { icon: Check, className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  fair: { icon: Info, className: "bg-amber-500/15 text-amber-800 dark:text-amber-300" },
  attention: { icon: TriangleAlert, className: "bg-red-500/15 text-red-700 dark:text-red-300" },
  info: { icon: Info, className: "bg-muted text-muted-foreground" },
  na: { icon: CircleHelp, className: "bg-muted text-muted-foreground" },
};

/** Badge status: ikon + teks (tidak hanya warna). */
export function StatusBadge({ status }: { status: MetricStatus }) {
  const { icon: Icon, className } = STATUS_STYLE[status];
  return (
    <Badge variant="outline" className={cn("border-transparent", className)}>
      <Icon aria-hidden />
      {STATUS_LABELS[status]}
    </Badge>
  );
}

function valueText(m: HealthMetric): string {
  if (m.value === null) return m.key === "debtToAsset" && m.status === "attention" ? "Aset 0" : "–";
  return m.unit === "months" ? formatMonths(m.value) : formatPercent(m.value);
}

/**
 * Baris perhitungan berangka: rumus dengan angka input yang sebenarnya, mis.
 * "(Rp 30.000.000 − Rp 13.000.000) ÷ Rp 30.000.000 = 56,7%". null bila metrik tidak dapat dihitung.
 */
function calculationText(m: HealthMetric, currency: string): string | null {
  if (m.value === null) return null;
  const input = (label: string) => {
    const i = m.inputs.find((x) => x.label === label);
    return i ? formatFact(i.value, i.kind, currency) : null;
  };
  const result = valueText(m);
  const parts = (() => {
    switch (m.key) {
      case "savingRate": {
        const inc = input("Pemasukan");
        const exp = input("Pengeluaran");
        return inc && exp ? `(${inc} − ${exp}) ÷ ${inc}` : null;
      }
      case "emergencyFund": {
        const liquidRaw = m.inputs.find((x) => x.label === "Saldo akun likuid");
        const avg = input("Rata-rata pengeluaran per bulan");
        if (!liquidRaw || !avg) return null;
        const liquid = formatFact(liquidRaw.value, liquidRaw.kind, currency);
        // Saldo likuid negatif dihitung 0 (lihat rumus).
        return `${liquidRaw.value.startsWith("-") ? `max(0; ${liquid})` : liquid} ÷ ${avg}`;
      }
      case "debtToAsset": {
        const l = input("Total liabilitas");
        const a = input("Total aset");
        return l && a ? `${l} ÷ ${a}` : null;
      }
      case "debtService": {
        const paid = input("Pembayaran utang (pokok + bunga)");
        const inc = input("Pemasukan");
        return paid && inc ? `${paid} ÷ ${inc}` : null;
      }
      case "investmentShare": {
        const inv = input("Nilai investasi");
        const a = input("Total aset");
        return inv && a ? `${inv} ÷ ${a}` : null;
      }
      default:
        return null;
    }
  })();
  return parts ? `${parts} = ${result}` : null;
}

/** Satu metrik: nilai, status, dan rincian (rumus, input, perhitungan berangka, ambang). */
export function MetricCard({ metric, currency, targetMonths }: { metric: HealthMetric; currency: string; targetMonths: number }) {
  const thresholds = metric.thresholds ?? (metric.key === "emergencyFund" ? emergencyFundThresholds(targetMonths) : null);
  const calculation = calculationText(metric, currency);
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription>{metric.label}</CardDescription>
        <CardTitle className="text-2xl font-semibold tabular-nums">{valueText(metric)}</CardTitle>
        <div>
          <StatusBadge status={metric.status} />
        </div>
      </CardHeader>
      <CardContent className="space-y-2 text-xs">
        {metric.note ? <p className="text-muted-foreground">{metric.note}</p> : null}
        <details className="group">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Rumus dan perhitungan</summary>
          <div className="mt-2 space-y-2">
            <p>
              <span className="font-medium">Rumus:</span> {metric.formula}
            </p>
            {metric.inputs.length > 0 ? (
              <div className="space-y-1">
                <p className="font-medium">Input</p>
                <dl className="space-y-1">
                  {metric.inputs.map((i) => (
                    <div key={i.label} className="flex items-baseline justify-between gap-3">
                      <dt className="text-muted-foreground">{i.label}</dt>
                      <dd className="text-right font-medium tabular-nums">{formatFact(i.value, i.kind, currency)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ) : null}
            <p>
              <span className="font-medium">Perhitungan:</span>{" "}
              <span className="tabular-nums">{calculation ?? `Hasil ${valueText(metric)}`}</span>
            </p>
            {thresholds ? (
              <p>
                <span className="font-medium">Ambang:</span> {thresholds}
              </p>
            ) : null}
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
