"use client";

import Link from "next/link";
import { useState } from "react";
import { HandCoins, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/shared/empty-state";
import { MoneyText } from "@/components/shared/money-text";
import { PageHeader } from "@/components/shared/page-header";
import { ProgressBar } from "@/components/shared/progress-bar";
import { formatDate } from "@/lib/dates";
import {
  DEBT_KIND_LABELS,
  DEBT_STATUS_LABELS,
  INSTALLMENT_STATUS_LABELS,
} from "@/lib/finance-labels";
import { formatPercent } from "@/lib/money";
import type { DebtView } from "@/server/modules/debts/debts.service";
import { DebtActions } from "./debt-actions";
import { DebtFormDialog } from "./debt-form-dialog";
import type { DebtAccount } from "./debt-types";

type Props = {
  debts: DebtView[];
  accounts: DebtAccount[];
  baseCurrency: string;
  totals: { payable: string; receivable: string; missingRates: string[] };
};

const STATUS_VARIANT = {
  ACTIVE: "secondary",
  PAID: "default",
  WRITTEN_OFF: "outline",
} as const;

export function DebtsView({ debts, accounts, baseCurrency, totals }: Props) {
  const [formOpen, setFormOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);

  function openForm() {
    setFormKey((k) => k + 1);
    setFormOpen(true);
  }

  const payables = debts.filter((d) => d.kind === "PAYABLE");
  const receivables = debts.filter((d) => d.kind === "RECEIVABLE");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Utang & Piutang"
        description="Catat pinjaman, cicilan, dan pembayarannya. Pokok tidak dihitung sebagai pengeluaran; hanya bunga."
        actions={
          <Button onClick={openForm}>
            <Plus /> Tambah
          </Button>
        }
      />

      {totals.missingRates.length > 0 ? (
        <p
          role="status"
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"
        >
          Belum ada kurs untuk {totals.missingRates.join(", ")}. Sisa dalam mata
          uang tersebut belum ikut dijumlahkan.
        </p>
      ) : null}

      {debts.length === 0 ? (
        <EmptyState
          icon={HandCoins}
          title="Belum ada utang atau piutang"
          description="Catat KTA, cicilan, atau uang yang kamu pinjamkan ke teman untuk memantau sisa dan jatuh tempo."
          action={
            <Button onClick={openForm}>
              <Plus /> Tambah utang/piutang
            </Button>
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Card size="sm">
              <CardHeader>
                <CardDescription>Total sisa utang</CardDescription>
                <CardTitle className="text-xl">
                  <MoneyText value={totals.payable} currency={baseCurrency} />
                </CardTitle>
              </CardHeader>
            </Card>
            <Card size="sm">
              <CardHeader>
                <CardDescription>Total sisa piutang</CardDescription>
                <CardTitle className="text-xl">
                  <MoneyText
                    value={totals.receivable}
                    currency={baseCurrency}
                  />
                </CardTitle>
              </CardHeader>
            </Card>
          </div>
          <DebtSection
            title={`${DEBT_KIND_LABELS.PAYABLE} saya`}
            items={payables}
            accounts={accounts}
          />
          <DebtSection
            title={`${DEBT_KIND_LABELS.RECEIVABLE} saya`}
            items={receivables}
            accounts={accounts}
          />
        </>
      )}

      <DebtFormDialog
        key={formKey}
        open={formOpen}
        onOpenChange={setFormOpen}
        item={null}
        accounts={accounts}
      />
    </div>
  );
}

function DebtSection({
  title,
  items,
  accounts,
}: {
  title: string;
  items: DebtView[];
  accounts: DebtAccount[];
}) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title} className="space-y-3">
      <h3 className="text-sm font-medium text-muted-foreground">{title}</h3>
      <div className="grid gap-4 lg:grid-cols-2">
        {items.map((d) => (
          <DebtCard key={d.id} debt={d} accounts={accounts} />
        ))}
      </div>
    </section>
  );
}

function DebtCard({
  debt: d,
  accounts,
}: {
  debt: DebtView;
  accounts: DebtAccount[];
}) {
  const percent = formatPercent(String(d.progress), 0);
  const payable = d.kind === "PAYABLE";
  const next = d.nextInstallment;
  return (
    <Card className={d.status === "WRITTEN_OFF" ? "opacity-70" : undefined}>
      <CardHeader>
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex flex-wrap items-center gap-2">
            <Link href={`/debts/${d.id}`} className="truncate hover:underline">
              {d.counterparty}
            </Link>
            <Badge variant={STATUS_VARIANT[d.status]}>
              {DEBT_STATUS_LABELS[d.status]}
            </Badge>
            {d.overdueCount > 0 ? (
              <Badge variant="destructive">
                {d.overdueCount} cicilan terlambat
              </Badge>
            ) : null}
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {DEBT_KIND_LABELS[d.kind]} · mulai {formatDate(d.startDate)}
            {d.interestRate ? ` · bunga ${Number(d.interestRate)}%/tahun` : ""}
            {d.dueDate ? ` · jatuh tempo ${formatDate(d.dueDate)}` : ""}
          </p>
        </div>
        <CardAction>
          <DebtActions debt={d} accounts={accounts} />
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-3">
        <ProgressBar
          ratio={d.progress}
          tone={d.status === "PAID" ? "success" : "ok"}
          label={`${DEBT_KIND_LABELS[d.kind]} ${d.counterparty}`}
          valueText={`${percent} ${payable ? "terbayar" : "diterima"}, ${DEBT_STATUS_LABELS[d.status]}`}
        />
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <p>
            Sisa{" "}
            <MoneyText
              value={d.remaining}
              currency={d.currency}
              className="font-medium"
            />{" "}
            dari <MoneyText value={d.principal} currency={d.currency} />
          </p>
          <span className="tabular-nums">{percent}</span>
        </div>
        {d.status === "ACTIVE" && next ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            Berikutnya: cicilan ke-{next.sequence}, {formatDate(next.dueDate)},{" "}
            <MoneyText value={next.amount} currency={d.currency} />
            <Badge
              variant={next.status === "OVERDUE" ? "destructive" : "secondary"}
            >
              {INSTALLMENT_STATUS_LABELS[next.status]}
            </Badge>
          </p>
        ) : null}
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={<Link href={`/debts/${d.id}`} />}
        >
          {d.status === "ACTIVE"
            ? payable
              ? "Detail & bayar"
              : "Detail & terima"
            : "Detail"}
        </Button>
      </CardContent>
    </Card>
  );
}
