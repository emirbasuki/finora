"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoneyText } from "@/components/shared/money-text";
import { apiFetch } from "@/lib/api-client";
import { today } from "@/lib/dates";
import { money, parseMoneyInput } from "@/lib/money";

type Account = { id: string; name: string; currency: string; balance: string; isLiability: boolean };

type Props = {
  account: Account | null;
  onOpenChange: (open: boolean) => void;
};

/**
 * Rekonsiliasi satu akun: masukkan saldo yang terlihat di aplikasi bank/e-wallet,
 * lihat selisihnya, lalu pilih: sesuaikan otomatis atau cari transaksi yang terlewat.
 */
export function BalanceCheckDialog({ account, onOpenChange }: Props) {
  const router = useRouter();
  const [raw, setRaw] = useState("");
  const [pending, setPending] = useState<"adjust" | "keep" | null>(null);

  const parsed = (() => {
    if (!raw.trim()) return null;
    try {
      const value = parseMoneyInput(raw);
      // Kartu kredit: pengguna mengetik tagihan (positif), saldo di ledger negatif.
      return account?.isLiability && value.gt(0) ? value.neg() : value;
    } catch {
      return undefined;
    }
  })();
  const difference = parsed && account ? parsed.minus(money(account.balance)) : null;

  function close(open: boolean) {
    if (!open) setRaw("");
    onOpenChange(open);
  }

  async function submit(adjust: boolean) {
    if (!account || !parsed) return;
    setPending(adjust ? "adjust" : "keep");
    try {
      const check = await apiFetch<{ status: string }>("/api/v1/balance-checks", {
        method: "POST",
        body: { accountId: account.id, checkedDate: today(), actualBalance: parsed.toFixed(), adjust },
      });
      toast.success(
        check.status === "MATCHED"
          ? `Saldo ${account.name} cocok.`
          : check.status === "ADJUSTED"
            ? "Selisih dicatat sebagai penyesuaian."
            : "Selisih disimpan. Cari transaksi yang terlewat lalu cek ulang.",
      );
      close(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan cek saldo.");
    } finally {
      setPending(null);
    }
  }

  return (
    <Dialog open={account !== null} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Cek saldo {account?.name}</DialogTitle>
          <DialogDescription>Buka aplikasi bank/e-wallet, lalu ketik saldo yang tertera di sana.</DialogDescription>
        </DialogHeader>
        {account ? (
          <div className="space-y-4">
            <div className="flex items-center justify-between rounded-lg bg-muted/50 px-3 py-2 text-sm">
              <span className="text-muted-foreground">Saldo di Finora hari ini</span>
              <MoneyText value={account.balance} currency={account.currency} className="font-medium" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bc-actual">{account.isLiability ? "Tagihan di aplikasi bank" : "Saldo di aplikasi bank"}</Label>
              <Input
                id="bc-actual"
                inputMode="decimal"
                autoFocus
                value={raw}
                onChange={(e) => setRaw(e.target.value)}
                aria-invalid={parsed === undefined}
                aria-describedby="bc-result"
                placeholder="mis. 1.250.000"
              />
            </div>
            <div id="bc-result" aria-live="polite" className="min-h-10 text-sm">
              {parsed === undefined ? (
                <p className="text-destructive">Nominal tidak valid.</p>
              ) : difference === null ? null : difference.isZero() ? (
                <p className="font-medium text-emerald-600 dark:text-emerald-400">Cocok. Tidak ada selisih.</p>
              ) : (
                <p>
                  Selisih <MoneyText value={difference} currency={account.currency} colorize showPlus className="font-semibold" />.{" "}
                  <span className="text-muted-foreground">
                    {difference.gt(0)
                      ? "Ada uang masuk yang belum dicatat, atau pengeluaran tercatat berlebih."
                      : "Ada pengeluaran yang belum dicatat (mis. biaya admin)."}
                  </span>
                </p>
              )}
            </div>
          </div>
        ) : null}
        <DialogFooter className="gap-2 sm:flex-col sm:items-stretch">
          {difference && !difference.isZero() ? (
            <>
              <Button onClick={() => submit(true)} disabled={pending !== null}>
                {pending === "adjust" ? "Menyimpan…" : "Sesuaikan otomatis"}
              </Button>
              <Button variant="outline" onClick={() => submit(false)} disabled={pending !== null}>
                {pending === "keep" ? "Menyimpan…" : "Simpan selisih, saya cari dulu"}
              </Button>
            </>
          ) : (
            <Button onClick={() => submit(false)} disabled={pending !== null || !parsed}>
              {pending ? "Menyimpan…" : "Simpan hasil cek"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
