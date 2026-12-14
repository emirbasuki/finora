"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronLeft,
  ChevronRight,
  MoreHorizontal,
  Pencil,
  PiggyBank,
  Plus,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/shared/empty-state";
import { MoneyText } from "@/components/shared/money-text";
import { PageHeader } from "@/components/shared/page-header";
import { ProgressBar } from "@/components/shared/progress-bar";
import { apiFetch } from "@/lib/api-client";
import { formatDate, type DateOnly } from "@/lib/dates";
import {
  BUDGET_PERIOD_LABELS,
  BUDGET_PHASE_LABELS,
  BUDGET_STATUS_LABELS,
} from "@/lib/finance-labels";
import { formatPercent } from "@/lib/money";
import type { BudgetProgress } from "@/server/modules/budgets/budgets.service";
import { BudgetFormDialog, type FormCategory } from "./budget-form-dialog";

type Props = {
  budgets: BudgetProgress[];
  categories: FormCategory[];
  refDate: string | null;
  showArchived: boolean;
};

const TONE = { OK: "ok", WARNING: "warn", EXCEEDED: "danger" } as const;
const BADGE = {
  OK: "secondary",
  WARNING: "outline",
  EXCEEDED: "destructive",
} as const;

function href(date: string | null, archived: boolean) {
  const q = new URLSearchParams();
  if (date) q.set("date", date);
  if (archived) q.set("archived", "1");
  const s = q.toString();
  return s ? `/budgets?${s}` : "/budgets";
}

export function BudgetsView({
  budgets,
  categories,
  refDate,
  showArchived,
}: Props) {
  const router = useRouter();
  const [formOpen, setFormOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [editing, setEditing] = useState<BudgetProgress | null>(null);

  function openForm(item: BudgetProgress | null) {
    setEditing(item);
    setFormKey((k) => k + 1);
    setFormOpen(true);
  }

  async function act(fn: () => Promise<unknown>, success: string) {
    try {
      await fn();
      toast.success(success);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal.");
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Budget"
        description="Batasi pengeluaran per kategori dan pantau sisanya di tiap periode."
        actions={
          <>
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link href={href(refDate, !showArchived)} />}
            >
              {showArchived ? "Sembunyikan arsip" : "Tampilkan arsip"}
            </Button>
            <Button onClick={() => openForm(null)}>
              <Plus /> Tambah
            </Button>
          </>
        }
      />

      {refDate ? (
        <p className="text-sm text-muted-foreground">
          Menampilkan periode yang memuat {formatDate(refDate as DateOnly)}.{" "}
          <Link
            href={href(null, showArchived)}
            className="underline underline-offset-2"
          >
            Kembali ke periode berjalan
          </Link>
        </p>
      ) : null}

      {budgets.length === 0 ? (
        <EmptyState
          icon={PiggyBank}
          title="Belum ada budget"
          description="Buat budget bulanan atau mingguan untuk kategori seperti makan, belanja, atau transportasi."
          action={
            <Button onClick={() => openForm(null)}>
              <Plus /> Buat budget
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {budgets.map((b) => (
            <BudgetCard
              key={b.id}
              b={b}
              refDate={refDate}
              showArchived={showArchived}
              onEdit={() => openForm(b)}
              onArchive={() =>
                act(
                  () =>
                    apiFetch(`/api/v1/budgets/${b.id}/archive`, {
                      method: b.archived ? "DELETE" : "POST",
                    }),
                  b.archived ? "Budget dipulihkan." : "Budget diarsipkan.",
                )
              }
              onDelete={() => {
                if (
                  window.confirm(
                    `Hapus budget "${b.name}" secara permanen? Transaksi tidak terpengaruh.`,
                  )
                ) {
                  void act(
                    () =>
                      apiFetch(`/api/v1/budgets/${b.id}`, { method: "DELETE" }),
                    "Budget dihapus.",
                  );
                }
              }}
            />
          ))}
        </div>
      )}

      <BudgetFormDialog
        key={formKey}
        open={formOpen}
        onOpenChange={setFormOpen}
        item={editing}
        categories={categories}
      />
    </div>
  );
}

function BudgetCard({
  b,
  refDate,
  showArchived,
  onEdit,
  onArchive,
  onDelete,
}: {
  b: BudgetProgress;
  refDate: string | null;
  showArchived: boolean;
  onEdit: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const percent = formatPercent(String(b.ratio), 0);
  const over = b.remaining.startsWith("-");
  const statusText = BUDGET_STATUS_LABELS[b.status]!;
  const valueText = `${percent} terpakai, ${statusText}`;

  return (
    <Card>
      <CardHeader>
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex flex-wrap items-center gap-2">
            <span className="truncate">{b.name}</span>
            {b.archived ? <Badge variant="outline">Diarsipkan</Badge> : null}
          </CardTitle>
          <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            <span>{BUDGET_PERIOD_LABELS[b.periodType]}</span>
            <span aria-hidden>·</span>
            {b.prevDate ? (
              <Link
                href={href(b.prevDate, showArchived)}
                aria-label="Periode sebelumnya"
                className="inline-flex rounded p-0.5 hover:bg-muted"
              >
                <ChevronLeft className="size-3.5" />
              </Link>
            ) : null}
            <span>
              {formatDate(b.period.start)} – {formatDate(b.period.end)}
            </span>
            {b.nextDate ? (
              <Link
                href={href(b.nextDate, showArchived)}
                aria-label="Periode berikutnya"
                className="inline-flex rounded p-0.5 hover:bg-muted"
              >
                <ChevronRight className="size-3.5" />
              </Link>
            ) : null}
            {b.period.phase !== "ACTIVE" ? (
              <Badge variant="outline">
                {BUDGET_PHASE_LABELS[b.period.phase]}
              </Badge>
            ) : null}
          </p>
        </div>
        <CardAction>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Aksi untuk ${b.name}`}
                />
              }
            >
              <MoreHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              <DropdownMenuItem onClick={onEdit}>
                <Pencil /> Ubah
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onArchive}>
                {b.archived ? <ArchiveRestore /> : <Archive />}{" "}
                {b.archived ? "Pulihkan" : "Arsipkan"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <Trash2 /> Hapus
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-3">
        <ProgressBar
          ratio={b.ratio}
          tone={TONE[b.status]}
          label={`Budget ${b.name}`}
          valueText={valueText}
        />
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <p>
            <MoneyText
              value={b.spent}
              currency={b.currency}
              className="font-medium"
            />{" "}
            dari <MoneyText value={b.amount} currency={b.currency} />
          </p>
          <p className="flex items-center gap-2">
            <span className="tabular-nums">{percent}</span>
            <Badge variant={BADGE[b.status]}>{statusText}</Badge>
          </p>
        </div>
        <p className="text-sm text-muted-foreground">
          {over ? "Lebih " : "Sisa "}
          <MoneyText
            value={over ? b.remaining.slice(1) : b.remaining}
            currency={b.currency}
          />
        </p>
        {b.missingRates.length > 0 ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            Kurs {b.missingRates.join(", ")} belum tersedia, transaksinya belum
            terhitung.
          </p>
        ) : null}

        <ul className="space-y-2 border-t pt-3">
          {b.categories.map((c) => (
            <li key={c.categoryId} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate">
                  {c.parentName ? `${c.parentName} › ` : ""}
                  {c.name}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  <MoneyText value={c.spent} currency={b.currency} />
                  {c.limit ? (
                    <>
                      {" / "}
                      <MoneyText value={c.limit} currency={b.currency} />
                      {c.status ? ` · ${BUDGET_STATUS_LABELS[c.status]}` : ""}
                    </>
                  ) : null}
                </span>
              </div>
              {c.limit && c.ratio !== null && c.status ? (
                <ProgressBar
                  ratio={c.ratio}
                  tone={TONE[c.status]}
                  label={`Kategori ${c.name}`}
                  valueText={`${formatPercent(String(c.ratio), 0)} terpakai, ${BUDGET_STATUS_LABELS[c.status]}`}
                  className="h-1.5"
                />
              ) : null}
            </li>
          ))}
        </ul>
        {refDate === null && b.period.phase === "ENDED" ? (
          <p className="text-xs text-muted-foreground">
            Periode budget ini sudah berakhir.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
