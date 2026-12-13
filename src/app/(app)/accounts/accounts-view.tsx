"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Archive, ArchiveRestore, BadgeCheck, List, MoreHorizontal, Pencil, Plus, Trash2, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { BalanceCheckDialog } from "@/components/finance/balance-check-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { MoneyText } from "@/components/shared/money-text";
import { PageHeader } from "@/components/shared/page-header";
import { apiFetch } from "@/lib/api-client";
import { ACCOUNT_TYPE_ICONS, ACCOUNT_TYPE_LABELS, ACCOUNT_TYPE_ORDER } from "@/lib/finance-labels";
import type { AccountView } from "@/server/modules/accounts/accounts.service";
import { AccountFormDialog } from "./account-form-dialog";

type Props = {
  accounts: AccountView[];
  summary: { totalAssets: string; totalLiabilities: string; netWorth: string };
  showArchived: boolean;
};

export function AccountsView({ accounts, summary, showArchived }: Props) {
  const router = useRouter();
  const [formOpen, setFormOpen] = useState(false);
  // Kunci baru tiap kali dibuka: form selalu mulai dari nilai bersih.
  const [formKey, setFormKey] = useState(0);
  const [editing, setEditing] = useState<AccountView | null>(null);
  const [checking, setChecking] = useState<AccountView | null>(null);

  const active = accounts.filter((a) => !a.archivedAt);
  const archived = accounts.filter((a) => a.archivedAt);
  const groups = ACCOUNT_TYPE_ORDER.map((type) => ({ type, items: active.filter((a) => a.type === type) })).filter(
    (g) => g.items.length > 0,
  );

  function openCreate() {
    setEditing(null);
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

  // Fungsi render biasa (bukan komponen di dalam render) agar baris tidak di-mount ulang tiap state berubah.
  function renderAccountRow(a: AccountView) {
    const Icon = ACCOUNT_TYPE_ICONS[a.type] ?? Wallet;
    return (
      <li key={a.id} className="flex items-center gap-3 py-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
          <Icon className="size-4 text-muted-foreground" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 truncate text-sm font-medium">
            {a.name}
            {a.archivedAt ? <Badge variant="outline">Diarsipkan</Badge> : null}
            {!a.includeInNetWorth ? <Badge variant="outline">Tidak dihitung</Badge> : null}
          </p>
          <p className="truncate text-xs text-muted-foreground">{a.institution ?? ACCOUNT_TYPE_LABELS[a.type]}</p>
        </div>
        <MoneyText value={a.balance} currency={a.currency} colorize={a.isLiability} className="text-sm font-medium" />
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Aksi untuk ${a.name}`} />}>
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            <DropdownMenuItem render={<Link href={`/transactions?accountId=${a.id}`} />}>
              <List /> Lihat transaksi
            </DropdownMenuItem>
            {!a.archivedAt ? (
              <DropdownMenuItem onClick={() => setChecking(a)}>
                <BadgeCheck /> Cek saldo
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onClick={() => {
                setEditing(a);
                setFormKey((k) => k + 1);
                setFormOpen(true);
              }}
            >
              <Pencil /> Ubah
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {a.archivedAt ? (
              <DropdownMenuItem
                onClick={() => act(() => apiFetch(`/api/v1/accounts/${a.id}/archive`, { method: "DELETE" }), "Akun diaktifkan.")}
              >
                <ArchiveRestore /> Aktifkan kembali
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                onClick={() => act(() => apiFetch(`/api/v1/accounts/${a.id}/archive`, { method: "POST" }), "Akun diarsipkan.")}
              >
                <Archive /> Arsipkan
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              variant="destructive"
              onClick={() => {
                if (window.confirm(`Hapus permanen akun "${a.name}"? Hanya bisa untuk akun tanpa riwayat transaksi.`)) {
                  void act(() => apiFetch(`/api/v1/accounts/${a.id}`, { method: "DELETE" }), "Akun dihapus.");
                }
              }}
            >
              <Trash2 /> Hapus
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </li>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Akun"
        description="Saldo dihitung dari riwayat transaksi, tidak pernah diketik manual."
        actions={
          <Button onClick={openCreate}>
            <Plus /> Tambah akun
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        {[
          { label: "Total aset", value: summary.totalAssets },
          { label: "Total liabilitas", value: summary.totalLiabilities },
          { label: "Kekayaan bersih (kas)", value: summary.netWorth },
        ].map((s) => (
          <Card key={s.label} size="sm">
            <CardHeader>
              <CardTitle className="text-sm font-normal text-muted-foreground">{s.label}</CardTitle>
            </CardHeader>
            <CardContent>
              <MoneyText value={s.value} className="text-xl font-semibold" />
            </CardContent>
          </Card>
        ))}
      </div>

      {active.length === 0 ? (
        <EmptyState
          icon={Wallet}
          title="Belum ada akun"
          description="Tambahkan rekening bank, e-wallet, atau dompet tunai beserta saldonya saat ini."
          action={
            <Button onClick={openCreate}>
              <Plus /> Tambah akun
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {groups.map((g) => (
            <Card key={g.type}>
              <CardHeader>
                <CardTitle className="text-sm">{ACCOUNT_TYPE_LABELS[g.type]}</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="-my-3 divide-y">
                  {g.items.map((a) => renderAccountRow(a))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <div className="flex justify-end">
        <Button variant="link" size="sm" nativeButton={false} render={<Link href={showArchived ? "/accounts" : "/accounts?archived=1"} />}>
          {showArchived ? "Sembunyikan akun diarsipkan" : "Tampilkan akun diarsipkan"}
        </Button>
      </div>

      {showArchived && archived.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Diarsipkan</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="-my-3 divide-y">
              {archived.map((a) => renderAccountRow(a))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <AccountFormDialog key={formKey} open={formOpen} onOpenChange={setFormOpen} account={editing} />
      <BalanceCheckDialog account={checking} onOpenChange={(o) => !o && setChecking(null)} />
    </div>
  );
}
