"use client";

import Link from "next/link";
import { useState } from "react";
import { AlertTriangle, BadgeCheck, CheckCircle2, CircleDashed } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BalanceCheckDialog } from "@/components/finance/balance-check-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { MoneyText } from "@/components/shared/money-text";
import { PageHeader } from "@/components/shared/page-header";
import { formatDate } from "@/lib/dates";
import { BALANCE_CHECK_STATUS } from "@/lib/finance-labels";
import { cn } from "@/lib/utils";
import type { BalanceCheckView, ReconciliationStatus } from "@/server/modules/reconciliation/reconciliation.service";

type Row = ReconciliationStatus & { isLiability: boolean };

function StatusBadge({ status }: { status: string }) {
  const s = BALANCE_CHECK_STATUS[status];
  if (!s) return null;
  return (
    <Badge
      variant="outline"
      className={cn(
        s.tone === "ok" && "border-emerald-600/40 text-emerald-700 dark:text-emerald-400",
        s.tone === "warn" && "border-amber-600/40 text-amber-700 dark:text-amber-400",
      )}
    >
      {s.label}
    </Badge>
  );
}

export function ReconcileView({ overview, history }: { overview: Row[]; history: BalanceCheckView[] }) {
  const [checking, setChecking] = useState<Row | null>(null);
  const attention = overview.filter((o) => o.needsAttention).length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Rekonsiliasi"
        description="Cocokkan saldo Finora dengan saldo di aplikasi bank & e-wallet. Lakukan rutin, mis. tiap minggu."
      />

      {overview.length === 0 ? (
        <EmptyState
          icon={BadgeCheck}
          title="Belum ada akun"
          description="Tambahkan akun dulu, lalu cocokkan saldonya di sini."
          action={<Button nativeButton={false} render={<Link href="/accounts" />}>Ke halaman Akun</Button>}
        />
      ) : (
        <>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {attention === 0
              ? "Semua akun sudah dicek dalam 30 hari terakhir dan cocok."
              : `${attention} akun perlu dicek.`}
          </p>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {overview.map((o) => {
              const Icon = !o.lastCheck ? CircleDashed : o.needsAttention ? AlertTriangle : CheckCircle2;
              return (
                <Card key={o.accountId} size="sm">
                  <CardHeader>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <CardTitle className="truncate text-sm">{o.accountName}</CardTitle>
                        <CardDescription className="text-xs">
                          {o.lastCheck
                            ? `Dicek ${formatDate(o.lastCheck.checkedDate)}${o.daysSinceCheck ? ` (${o.daysSinceCheck} hari lalu)` : " (hari ini)"}`
                            : "Belum pernah dicek"}
                        </CardDescription>
                      </div>
                      <Icon
                        aria-hidden
                        className={cn(
                          "size-5 shrink-0",
                          !o.lastCheck && "text-muted-foreground",
                          o.lastCheck && o.needsAttention && "text-amber-500",
                          o.lastCheck && !o.needsAttention && "text-emerald-500",
                        )}
                      />
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="flex items-baseline justify-between">
                      <span className="text-xs text-muted-foreground">Saldo Finora</span>
                      <MoneyText value={o.balance} currency={o.currency} className="font-semibold" />
                    </div>
                    {o.lastCheck ? (
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <StatusBadge status={o.lastCheck.status} />
                        {o.lastCheck.status === "UNRESOLVED" ? (
                          <span>
                            Selisih <MoneyText value={o.lastCheck.difference} currency={o.currency} colorize showPlus />
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                    <Button
                      size="sm"
                      variant={o.needsAttention ? "default" : "outline"}
                      className="w-full"
                      onClick={() => setChecking(o)}
                    >
                      Cek saldo
                    </Button>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </>
      )}

      {history.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Riwayat cek saldo</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="-mx-4 overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr className="border-b">
                    <th scope="col" className="px-4 py-2 text-left font-medium">Tanggal</th>
                    <th scope="col" className="px-4 py-2 text-left font-medium">Akun</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">Saldo bank</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">Saldo Finora</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">Selisih</th>
                    <th scope="col" className="px-4 py-2 text-left font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {history.map((h) => (
                    <tr key={h.id}>
                      <td className="px-4 py-2 whitespace-nowrap">{formatDate(h.checkedDate)}</td>
                      <td className="px-4 py-2">{h.accountName}</td>
                      <td className="px-4 py-2 text-right"><MoneyText value={h.actualBalance} /></td>
                      <td className="px-4 py-2 text-right"><MoneyText value={h.computedBalance} /></td>
                      <td className="px-4 py-2 text-right"><MoneyText value={h.difference} colorize showPlus /></td>
                      <td className="px-4 py-2"><StatusBadge status={h.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <BalanceCheckDialog
        account={
          checking
            ? {
                id: checking.accountId,
                name: checking.accountName,
                currency: checking.currency,
                balance: checking.balance,
                isLiability: checking.isLiability,
              }
            : null
        }
        onOpenChange={(o) => !o && setChecking(null)}
      />
    </div>
  );
}
