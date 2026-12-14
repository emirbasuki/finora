"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { MoreHorizontal, Pause, Pencil, Play, Plus, Repeat, Trash2, Zap } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { apiFetch } from "@/lib/api-client";
import { formatDate } from "@/lib/dates";
import { describeRecurrence, RECURRING_STATUS_LABELS, TRANSACTION_TYPE_LABELS } from "@/lib/finance-labels";
import type { RecurringView as Item } from "@/server/modules/recurring/recurring.service";
import { RecurringFormDialog, type FormAccount, type FormCategory } from "./recurring-form-dialog";

type Props = { items: Item[]; accounts: FormAccount[]; categories: FormCategory[] };

const STATUS_VARIANT = { ACTIVE: "default", PAUSED: "secondary", FINISHED: "outline" } as const;

export function RecurringView({ items, accounts, categories }: Props) {
  const router = useRouter();
  const [formOpen, setFormOpen] = useState(false);
  // Kunci baru tiap kali dibuka: form selalu mulai dari nilai bersih.
  const [formKey, setFormKey] = useState(0);
  const [editing, setEditing] = useState<Item | null>(null);
  const [running, setRunning] = useState(false);

  function openForm(item: Item | null) {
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

  async function runNow() {
    setRunning(true);
    try {
      const res = await apiFetch<{ created: number }>("/api/v1/recurring/run", { method: "POST" });
      toast.success(res.created > 0 ? `${res.created} transaksi dibuat.` : "Tidak ada transaksi yang jatuh tempo.");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menjalankan.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Transaksi Berulang"
        description="Gaji, tagihan, atau cicilan yang dicatat otomatis sesuai jadwal."
        actions={
          <>
            <Button variant="outline" onClick={runNow} disabled={running || items.length === 0}>
              <Zap /> {running ? "Menjalankan…" : "Jalankan sekarang"}
            </Button>
            <Button onClick={() => openForm(null)}>
              <Plus /> Tambah
            </Button>
          </>
        }
      />

      {items.length === 0 ? (
        <EmptyState
          icon={Repeat}
          title="Belum ada transaksi berulang"
          description="Tambahkan gaji bulanan, iuran, atau langganan agar tercatat otomatis tiap jatuh tempo."
          action={
            <Button onClick={() => openForm(null)}>
              <Plus /> Tambah
            </Button>
          }
        />
      ) : (
        <Card>
          <CardContent>
            <ul className="-my-3 divide-y">
              {items.map((r) => (
                <li key={r.id} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <span className="truncate">{r.description}</span>
                      <Badge variant={STATUS_VARIANT[r.status]}>{RECURRING_STATUS_LABELS[r.status]}</Badge>
                      <Badge variant="outline">{TRANSACTION_TYPE_LABELS[r.type]}</Badge>
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {describeRecurrence(r.frequency, r.interval)} · {r.accountName}
                      {r.toAccountName ? ` → ${r.toAccountName}` : r.categoryName ? ` · ${r.categoryName}` : ""}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {r.status === "FINISHED"
                        ? `Berakhir ${formatDate(r.endDate ?? r.nextRunDate)}`
                        : `Berikutnya ${formatDate(r.nextRunDate)}${r.endDate ? ` · sampai ${formatDate(r.endDate)}` : ""}`}
                    </p>
                  </div>
                  <MoneyText
                    value={r.type === "EXPENSE" ? `-${r.amount}` : r.amount}
                    currency={r.currency}
                    colorize={r.type !== "TRANSFER"}
                    className="text-sm font-medium"
                  />
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Aksi untuk ${r.description}`} />}>
                      <MoreHorizontal />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-44">
                      <DropdownMenuItem onClick={() => openForm(r)}>
                        <Pencil /> Ubah
                      </DropdownMenuItem>
                      {r.isActive ? (
                        <DropdownMenuItem
                          onClick={() =>
                            act(() => apiFetch(`/api/v1/recurring/${r.id}`, { method: "PATCH", body: { isActive: false } }), "Dijeda.")
                          }
                        >
                          <Pause /> Jeda
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem
                          onClick={() =>
                            act(
                              () => apiFetch(`/api/v1/recurring/${r.id}`, { method: "PATCH", body: { isActive: true } }),
                              "Dilanjutkan. Kejadian yang terlewat selama jeda tidak dibuat.",
                            )
                          }
                        >
                          <Play /> Lanjutkan
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => {
                          if (window.confirm(`Hapus "${r.description}"? Transaksi yang sudah dibuat tetap ada.`)) {
                            void act(() => apiFetch(`/api/v1/recurring/${r.id}`, { method: "DELETE" }), "Dihapus.");
                          }
                        }}
                      >
                        <Trash2 /> Hapus
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <RecurringFormDialog
        key={formKey}
        open={formOpen}
        onOpenChange={setFormOpen}
        item={editing}
        accounts={accounts}
        categories={categories}
      />
    </div>
  );
}
