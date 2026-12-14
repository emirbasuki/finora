"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeft, CalendarClock, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/shared/empty-state";
import { MoneyText } from "@/components/shared/money-text";
import { PageHeader } from "@/components/shared/page-header";
import { ProgressBar } from "@/components/shared/progress-bar";
import { apiFetch } from "@/lib/api-client";
import { formatDate } from "@/lib/dates";
import { DEBT_KIND_LABELS, DEBT_STATUS_LABELS, INSTALLMENT_STATUS_LABELS } from "@/lib/finance-labels";
import { formatPercent } from "@/lib/money";
import type { DebtView } from "@/server/modules/debts/debts.service";
import { DebtActions } from "./debt-actions";
import type { DebtAccount } from "./debt-types";
import { PaymentDialog } from "./payment-dialog";
import { ScheduleDialog } from "./schedule-dialog";

const STATUS_VARIANT = { ACTIVE: "secondary", PAID: "default", WRITTEN_OFF: "outline" } as const;
const INSTALLMENT_VARIANT = { PAID: "default", DUE: "secondary", OVERDUE: "destructive" } as const;

export function DebtDetail({ debt: d, accounts }: { debt: DebtView; accounts: DebtAccount[] }) {
  const router = useRouter();
  const [payOpen, setPayOpen] = useState(false);
  const [payKey, setPayKey] = useState(0);
  const [payInstallment, setPayInstallment] = useState<string | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleKey, setScheduleKey] = useState(0);

  const payable = d.kind === "PAYABLE";
  const percent = formatPercent(String(d.progress), 0);
  const canPay = d.status === "ACTIVE";
  const hasInstallmentPayments = d.payments.some((p) => p.installmentId);

  function openPayment(installmentId: string | null) {
    setPayInstallment(installmentId);
    setPayKey((k) => k + 1);
    setPayOpen(true);
  }

  async function deletePayment(paymentId: string) {
    try {
      await apiFetch(`/api/v1/debts/${d.id}/payments/${paymentId}`, { method: "DELETE" });
      toast.success("Pembayaran dihapus.");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menghapus.");
    }
  }

  return (
    <div className="space-y-6">
      <Button variant="ghost" size="sm" nativeButton={false} render={<Link href="/debts" />}>
        <ArrowLeft /> Semua utang & piutang
      </Button>
      <PageHeader
        title={d.counterparty}
        description={`${DEBT_KIND_LABELS[d.kind]} · mulai ${formatDate(d.startDate)}${
          d.interestRate ? ` · bunga ${Number(d.interestRate)}%/tahun` : ""
        }${d.dueDate ? ` · jatuh tempo ${formatDate(d.dueDate)}` : ""}${d.accountName ? ` · ${d.accountName}` : ""}`}
        actions={
          <>
            {canPay ? (
              <Button onClick={() => openPayment(null)}>
                <Plus /> {payable ? "Catat pembayaran" : "Catat penerimaan"}
              </Button>
            ) : null}
            <DebtActions debt={d} accounts={accounts} afterDelete="/debts" />
          </>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Sisa <MoneyText value={d.remaining} currency={d.currency} />
            <Badge variant={STATUS_VARIANT[d.status]}>{DEBT_STATUS_LABELS[d.status]}</Badge>
          </CardTitle>
          <CardDescription>
            Pokok <MoneyText value={d.principal} currency={d.currency} />. {payable ? "Terbayar" : "Diterima"} pokok{" "}
            <MoneyText value={d.paidPrincipal} currency={d.currency} />, bunga{" "}
            <MoneyText value={d.paidInterest} currency={d.currency} />.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <ProgressBar
            ratio={d.progress}
            tone={d.status === "PAID" ? "success" : "ok"}
            label={`${DEBT_KIND_LABELS[d.kind]} ${d.counterparty}`}
            valueText={`${percent} ${payable ? "terbayar" : "diterima"}, ${DEBT_STATUS_LABELS[d.status]}`}
          />
          <p className="text-sm tabular-nums">{percent} {payable ? "terbayar" : "diterima"}</p>
          {d.description ? <p className="text-sm text-muted-foreground">{d.description}</p> : null}
          {d.status === "WRITTEN_OFF" ? (
            <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
              Dihapusbukukan: sisa tidak dihitung di kekayaan. Buka kembali dari menu aksi untuk mencatat pembayaran.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-start justify-between gap-2">
          <div className="space-y-1">
            <CardTitle>Jadwal cicilan</CardTitle>
            <CardDescription>Status ditentukan dari pembayaran yang tertaut ke tiap cicilan.</CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={hasInstallmentPayments}
            title={hasInstallmentPayments ? "Sudah ada pembayaran yang tertaut ke cicilan" : undefined}
            onClick={() => {
              setScheduleKey((k) => k + 1);
              setScheduleOpen(true);
            }}
          >
            <CalendarClock /> {d.installments.length > 0 ? "Ganti jadwal" : "Atur jadwal"}
          </Button>
        </CardHeader>
        <CardContent>
          {d.installments.length === 0 ? (
            <EmptyState
              icon={CalendarClock}
              title="Belum ada jadwal cicilan"
              description="Pembayaran tetap bisa dicatat kapan saja tanpa jadwal."
              className="p-6"
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Ke-</TableHead>
                  <TableHead>Jatuh tempo</TableHead>
                  <TableHead className="text-right">Cicilan</TableHead>
                  <TableHead className="text-right">Dibayar</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>
                    <span className="sr-only">Aksi</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {d.installments.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell>{i.sequence}</TableCell>
                    <TableCell>{formatDate(i.dueDate)}</TableCell>
                    <TableCell className="text-right">
                      <MoneyText value={i.amount} currency={d.currency} />
                    </TableCell>
                    <TableCell className="text-right">
                      <MoneyText value={i.paidAmount} currency={d.currency} />
                    </TableCell>
                    <TableCell>
                      <Badge variant={INSTALLMENT_VARIANT[i.status]}>{INSTALLMENT_STATUS_LABELS[i.status]}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {canPay && i.status !== "PAID" ? (
                        <Button size="xs" variant="outline" onClick={() => openPayment(i.id)}>
                          {payable ? "Bayar" : "Terima"}
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Riwayat {payable ? "pembayaran" : "penerimaan"}</CardTitle>
        </CardHeader>
        <CardContent>
          {d.payments.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">Belum ada pembayaran.</p>
          ) : (
            <ul className="divide-y text-sm">
              {d.payments.map((p) => (
                <li key={p.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">
                      {formatDate(p.date)}
                      {p.installmentSequence ? ` · cicilan ke-${p.installmentSequence}` : ""}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {[p.accountName, p.notes].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <div className="text-right tabular-nums">
                    <p>
                      Pokok <MoneyText value={p.principalAmount} currency={d.currency} />
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Bunga <MoneyText value={p.interestAmount} currency={d.currency} />
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Hapus pembayaran ${formatDate(p.date)}`}
                    onClick={() => {
                      if (window.confirm("Hapus pembayaran ini? Transaksi terkait ikut dihapus dan sisa dihitung ulang.")) {
                        void deletePayment(p.id);
                      }
                    }}
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <PaymentDialog
        key={`pay-${payKey}`}
        open={payOpen}
        onOpenChange={setPayOpen}
        debt={d}
        accounts={accounts}
        installmentId={payInstallment}
      />
      <ScheduleDialog key={`sch-${scheduleKey}`} open={scheduleOpen} onOpenChange={setScheduleOpen} debt={d} />
    </div>
  );
}
