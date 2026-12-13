"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Paperclip,
  Plus,
  RotateCcw,
  Scale,
  Search,
  Smartphone,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/shared/empty-state";
import { MoneyText } from "@/components/shared/money-text";
import { NativeSelect } from "@/components/shared/native-select";
import { PageHeader } from "@/components/shared/page-header";
import { apiFetch } from "@/lib/api-client";
import { formatDate, type DateOnly } from "@/lib/dates";
import { TRANSACTION_TYPE_LABELS } from "@/lib/finance-labels";
import { formatMoney, money } from "@/lib/money";
import { TX_PERIODS, type TxPeriod } from "@/lib/transaction-period";
import { cn } from "@/lib/utils";
import type { TransactionList, TransactionView } from "@/server/modules/transactions/transactions.service";
import { TransactionFormDialog, signedAmount, type FormAccount, type FormCategory } from "./transaction-form-dialog";

type Filters = {
  period: TxPeriod;
  from: string;
  to: string;
  accountId: string;
  categoryId: string;
  type: string;
  q: string;
  sort: string;
  deleted: boolean;
};

type Props = {
  list: TransactionList;
  invalidFilter?: boolean;
  filters: Filters;
  accounts: FormAccount[];
  categories: FormCategory[];
};

const TYPE_ICONS = {
  INCOME: ArrowDownLeft,
  EXPENSE: ArrowUpRight,
  TRANSFER: ArrowLeftRight,
  ADJUSTMENT: Scale,
} as Record<string, typeof Scale>;

export function TransactionsView({ list, invalidFilter, filters, accounts, categories }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const [formOpen, setFormOpen] = useState(false);
  // Kunci baru tiap kali dibuka: form selalu mulai dari nilai bersih (tidak membawa isian lama).
  const [formKey, setFormKey] = useState(0);
  const [selected, setSelected] = useState<TransactionView | null>(null);
  const [q, setQ] = useState(filters.q);

  /** Ubah filter lewat URL: halaman server memuat ulang data sesuai filter. */
  function setFilters(patch: Record<string, string | null>, opts: { keepPage?: boolean } = {}) {
    const params = new URLSearchParams(searchParams.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") params.delete(k);
      else params.set(k, v);
    }
    if (!opts.keepPage) params.delete("page");
    startTransition(() => router.replace(`${pathname}?${params.toString()}`, { scroll: false }));
  }

  // Pencarian dijalankan setelah pengguna berhenti mengetik.
  useEffect(() => {
    if (q === filters.q) return;
    const t = setTimeout(() => setFilters({ q: q.trim() || null }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setFilters stabil secara perilaku (membaca URL saat dipanggil)
  }, [q]);

  function openCreate() {
    setSelected(null);
    setFormKey((k) => k + 1);
    setFormOpen(true);
  }

  function onDeleted(t: TransactionView) {
    toast("Transaksi dihapus.", {
      action: {
        label: "Urungkan",
        onClick: async () => {
          try {
            await apiFetch(`/api/v1/transactions/${t.id}/restore`, { method: "POST" });
            router.refresh();
          } catch (err) {
            toast.error(err instanceof Error ? err.message : "Gagal memulihkan.");
          }
        },
      },
    });
  }

  async function restore(t: TransactionView) {
    try {
      await apiFetch(`/api/v1/transactions/${t.id}/restore`, { method: "POST" });
      toast.success("Transaksi dipulihkan.");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal memulihkan.");
    }
  }

  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const net = money(list.totals.income).minus(list.totals.expense);

  // Kelompokkan per tanggal hanya saat diurutkan menurut tanggal.
  const groupByDate = filters.sort.startsWith("date");
  const groups: { date: DateOnly | null; items: TransactionView[] }[] = [];
  for (const t of list.items) {
    const last = groups.at(-1);
    if (groupByDate && last?.date === t.date) last.items.push(t);
    else if (!groupByDate && last) last.items.push(t);
    else groups.push({ date: groupByDate ? t.date : null, items: [t] });
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Transaksi"
        description="Semua pemasukan, pengeluaran, dan transfer antar akun."
        actions={
          <Button onClick={openCreate}>
            <Plus /> Catat transaksi
          </Button>
        }
      />

      <Card size="sm">
        <CardContent className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Cari keterangan atau catatan…"
              aria-label="Cari transaksi"
              className="pl-8"
            />
          </div>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
            <NativeSelect
              aria-label="Periode"
              value={filters.period}
              onChange={(e) => setFilters({ period: e.target.value, from: null, to: null })}
            >
              {Object.entries(TX_PERIODS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect aria-label="Akun" value={filters.accountId} onChange={(e) => setFilters({ accountId: e.target.value })}>
              <option value="">Semua akun</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.archived ? " (diarsipkan)" : ""}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect
              aria-label="Kategori"
              value={filters.categoryId}
              onChange={(e) => setFilters({ categoryId: e.target.value })}
            >
              <option value="">Semua kategori</option>
              {(["EXPENSE", "INCOME"] as const).map((kind) => (
                <optgroup key={kind} label={kind === "EXPENSE" ? "Pengeluaran" : "Pemasukan"}>
                  {categories
                    .filter((c) => c.kind === kind)
                    .flatMap((c) => [
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>,
                      ...c.children.map((ch) => (
                        <option key={ch.id} value={ch.id}>
                          {"  "}↳ {ch.name}
                        </option>
                      )),
                    ])}
                </optgroup>
              ))}
            </NativeSelect>
            <NativeSelect aria-label="Jenis" value={filters.type} onChange={(e) => setFilters({ type: e.target.value })}>
              <option value="">Semua jenis</option>
              <option value="EXPENSE">Pengeluaran</option>
              <option value="INCOME">Pemasukan</option>
              <option value="INCOME,EXPENSE">Pemasukan & pengeluaran</option>
              <option value="TRANSFER">Transfer</option>
              <option value="ADJUSTMENT">Penyesuaian</option>
            </NativeSelect>
            <NativeSelect aria-label="Urutkan" value={filters.sort} onChange={(e) => setFilters({ sort: e.target.value })}>
              <option value="date_desc">Terbaru</option>
              <option value="date_asc">Terlama</option>
              <option value="amount_desc">Nominal terbesar</option>
              <option value="amount_asc">Nominal terkecil</option>
            </NativeSelect>
            <NativeSelect
              aria-label="Tampilan"
              value={filters.deleted ? "deleted" : ""}
              onChange={(e) => setFilters({ deleted: e.target.value === "deleted" ? "true" : null })}
            >
              <option value="">Transaksi aktif</option>
              <option value="deleted">Terhapus</option>
            </NativeSelect>
          </div>
          {filters.period === "custom" ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Input
                type="date"
                aria-label="Dari tanggal"
                className="w-auto"
                defaultValue={filters.from}
                onChange={(e) => setFilters({ from: e.target.value })}
              />
              <span className="text-muted-foreground">s.d.</span>
              <Input
                type="date"
                aria-label="Sampai tanggal"
                className="w-auto"
                defaultValue={filters.to}
                onChange={(e) => setFilters({ to: e.target.value })}
              />
            </div>
          ) : null}
        </CardContent>
      </Card>

      {invalidFilter ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          Filter tidak valid (mis. tanggal mulai setelah tanggal akhir). Menampilkan transaksi bulan ini.
        </p>
      ) : null}

      {!filters.deleted ? (
        <div className="grid grid-cols-3 gap-2 text-sm">
          {[
            { label: "Pemasukan", value: list.totals.income, tone: "text-emerald-600 dark:text-emerald-400" },
            { label: "Pengeluaran", value: list.totals.expense, tone: "text-red-600 dark:text-red-400" },
            { label: "Selisih", value: net.toFixed(4), tone: "" },
          ].map((s) => (
            <div key={s.label} className="rounded-lg border px-3 py-2">
              <p className="text-xs text-muted-foreground">{s.label}</p>
              <MoneyText value={s.value} className={cn("font-semibold", s.tone)} />
            </div>
          ))}
        </div>
      ) : null}

      <div className={cn("space-y-4 transition-opacity", isPending && "opacity-60")} aria-busy={isPending}>
        {list.items.length === 0 ? (
          <EmptyState
            icon={ArrowLeftRight}
            title={filters.deleted ? "Tidak ada transaksi terhapus" : "Tidak ada transaksi"}
            description={
              filters.deleted ? "Transaksi yang dihapus muncul di sini dan bisa dipulihkan." : "Ubah filter atau catat transaksi baru."
            }
            action={
              filters.deleted ? null : (
                <Button onClick={openCreate}>
                  <Plus /> Catat transaksi
                </Button>
              )
            }
          />
        ) : (
          groups.map((g, i) => (
            <section key={g.date ?? i} aria-label={g.date ? formatDate(g.date, "id-ID", "long") : "Transaksi"}>
              {g.date ? <h3 className="mb-1 px-1 text-xs font-medium text-muted-foreground">{formatDate(g.date, "id-ID", "long")}</h3> : null}
              <Card size="sm" className="py-0">
                <ul className="divide-y">
                  {g.items.map((t) => (
                    <TransactionRow
                      key={t.id}
                      t={t}
                      accountId={filters.accountId || undefined}
                      showDate={!groupByDate}
                      deleted={filters.deleted}
                      onOpen={() => {
                        setSelected(t);
                        setFormKey((k) => k + 1);
                        setFormOpen(true);
                      }}
                      onRestore={() => restore(t)}
                    />
                  ))}
                </ul>
              </Card>
            </section>
          ))
        )}
      </div>

      {pages > 1 ? (
        <nav aria-label="Halaman" className="flex items-center justify-between text-sm">
          <Button
            variant="outline"
            size="sm"
            disabled={list.page <= 1}
            onClick={() => setFilters({ page: String(list.page - 1) }, { keepPage: true })}
          >
            <ChevronLeft /> Sebelumnya
          </Button>
          <span className="text-muted-foreground">
            Hal. {list.page} dari {pages} · {list.total} transaksi
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={list.page >= pages}
            onClick={() => setFilters({ page: String(list.page + 1) }, { keepPage: true })}
          >
            Berikutnya <ChevronRight />
          </Button>
        </nav>
      ) : null}

      <TransactionFormDialog
        key={formKey}
        open={formOpen}
        onOpenChange={setFormOpen}
        transaction={selected}
        accounts={accounts}
        categories={categories}
        onDeleted={onDeleted}
      />
    </div>
  );
}

function TransactionRow({
  t,
  accountId,
  showDate,
  deleted,
  onOpen,
  onRestore,
}: {
  t: TransactionView;
  accountId?: string;
  showDate: boolean;
  deleted: boolean;
  onOpen: () => void;
  onRestore: () => void;
}) {
  const Icon = TYPE_ICONS[t.type] ?? Scale;
  const amount = signedAmount(t, accountId);
  const entry = t.entries[0];
  const category = entry?.categoryName
    ? entry.parentCategoryName
      ? `${entry.parentCategoryName} › ${entry.categoryName}`
      : entry.categoryName
    : null;
  const accountsLabel =
    t.type === "TRANSFER"
      ? `${t.entries.find((e) => e.amount.startsWith("-"))?.accountName} → ${t.entries.find((e) => !e.amount.startsWith("-"))?.accountName}`
      : entry?.accountName;
  const isTransferView = t.type === "TRANSFER" && !accountId;

  const content = (
    <>
      <div
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-full bg-muted",
          t.type === "INCOME" && "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
          t.type === "EXPENSE" && "bg-red-500/10 text-red-600 dark:text-red-400",
        )}
      >
        <Icon className="size-4" aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 truncate text-sm font-medium">
          <span className="truncate">{t.description}</span>
          {t.source === "SHORTCUT" ? <Smartphone className="size-3.5 shrink-0 text-muted-foreground" aria-label="Dari iOS Shortcut" /> : null}
          {t.attachmentCount > 0 ? <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-label="Ada lampiran" /> : null}
          {t.isRefund ? <Badge variant="outline">Refund</Badge> : null}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {[showDate ? formatDate(t.date) : null, category ?? TRANSACTION_TYPE_LABELS[t.type], accountsLabel]
            .filter(Boolean)
            .join(" · ")}
          {t.children.length > 0 ? ` · biaya ${t.children.map((c) => formatMoney(c.amount)).join(", ")}` : ""}
        </p>
      </div>
      <MoneyText
        value={amount}
        colorize={!isTransferView}
        showPlus={!isTransferView}
        className={cn("text-sm font-medium", isTransferView && "text-muted-foreground")}
      />
    </>
  );

  if (deleted) {
    return (
      <li className="flex items-center gap-3 px-4 py-3 opacity-70">
        {content}
        {t.parentId ? (
          <span className="text-xs text-muted-foreground">Biaya transaksi lain</span>
        ) : (
          <Button variant="outline" size="sm" onClick={onRestore}>
            <RotateCcw /> Pulihkan
          </Button>
        )}
      </li>
    );
  }
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
      >
        {content}
      </button>
    </li>
  );
}
