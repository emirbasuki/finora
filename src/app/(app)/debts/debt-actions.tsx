"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Ban, MoreHorizontal, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { apiFetch } from "@/lib/api-client";
import type { DebtView } from "@/server/modules/debts/debts.service";
import { DebtFormDialog } from "./debt-form-dialog";
import type { DebtAccount } from "./debt-types";

type Props = {
  debt: DebtView;
  accounts: DebtAccount[];
  /** Halaman yang dibuka setelah dihapus (mis. "/debts" dari halaman detail). Kosong = muat ulang saja. */
  afterDelete?: string;
};

/** Menu aksi satu utang/piutang: ubah, hapusbukukan/buka kembali, hapus. */
export function DebtActions({ debt, accounts, afterDelete }: Props) {
  const router = useRouter();
  const [formOpen, setFormOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);

  async function act(fn: () => Promise<unknown>, success: string, then?: () => void) {
    try {
      await fn();
      toast.success(success);
      if (then) then();
      else router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal.");
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Aksi untuk ${debt.counterparty}`} />}>
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuItem
            onClick={() => {
              setFormKey((k) => k + 1);
              setFormOpen(true);
            }}
          >
            <Pencil /> Ubah
          </DropdownMenuItem>
          {debt.status === "WRITTEN_OFF" ? (
            <DropdownMenuItem
              onClick={() => act(() => apiFetch(`/api/v1/debts/${debt.id}/status`, { method: "PATCH", body: { status: "ACTIVE" } }), "Dibuka kembali.")}
            >
              <RotateCcw /> Buka kembali
            </DropdownMenuItem>
          ) : debt.status === "ACTIVE" ? (
            <DropdownMenuItem
              onClick={() => {
                if (window.confirm(`Hapusbukukan "${debt.counterparty}"? Sisa tidak lagi dihitung di kekayaan. Riwayat tetap tersimpan.`)) {
                  void act(
                    () => apiFetch(`/api/v1/debts/${debt.id}/status`, { method: "PATCH", body: { status: "WRITTEN_OFF" } }),
                    "Dihapusbukukan.",
                  );
                }
              }}
            >
              <Ban /> Hapusbukukan
            </DropdownMenuItem>
          ) : null}
          {debt.deletable ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onClick={() => {
                  const extra = debt.hasDisbursement ? " Transaksi pencairannya ikut dihapus." : "";
                  if (window.confirm(`Hapus "${debt.counterparty}"?${extra}`)) {
                    void act(
                      () => apiFetch(`/api/v1/debts/${debt.id}`, { method: "DELETE" }),
                      "Dihapus.",
                      afterDelete ? () => router.push(afterDelete) : undefined,
                    );
                  }
                }}
              >
                <Trash2 /> Hapus
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <DebtFormDialog key={formKey} open={formOpen} onOpenChange={setFormOpen} item={debt} accounts={accounts} />
    </>
  );
}
