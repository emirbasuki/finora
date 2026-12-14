"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormField } from "@/components/shared/form-field";
import { NativeSelect } from "@/components/shared/native-select";
import { apiFetch } from "@/lib/api-client";
import { ASSET_CLASS_LABELS, ASSET_UNIT_LABELS } from "@/lib/finance-labels";
import { ASSET_CLASSES, ASSET_UNITS } from "@/server/modules/investments/investments.schema";
import type { InvestmentDetailView } from "@/server/modules/investments/investments.types";
import { DEFAULT_UNIT, type InvestmentAccount } from "./investment-types";

const schema = z.object({
  accountId: z.string().min(1, "Pilih akun investasi"),
  assetClass: z.enum(ASSET_CLASSES),
  symbol: z.string().trim().max(30, "Maksimal 30 karakter"),
  name: z.string().trim().min(1, "Nama aset wajib diisi").max(150, "Maksimal 150 karakter"),
  /** "" = satuan bawaan kelas aset. */
  unit: z.string(),
  notes: z.string().max(2000, "Maksimal 2000 karakter"),
});
type Values = z.infer<typeof schema>;

function defaults(item: InvestmentDetailView | null, accounts: InvestmentAccount[]): Values {
  const firstActive = accounts.find((a) => !a.archived);
  return {
    accountId: item?.accountId ?? firstActive?.id ?? "",
    assetClass: item?.assetClass ?? "ID_STOCK",
    symbol: item?.symbol ?? "",
    name: item?.name ?? "",
    unit: item ? item.unit : "",
    notes: item?.notes ?? "",
  };
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null = tambah aset baru. */
  item: InvestmentDetailView | null;
  /** Hanya akun bertipe INVESTMENT. */
  accounts: InvestmentAccount[];
};

export function InvestmentFormDialog({ open, onOpenChange, item, accounts }: Props) {
  const router = useRouter();
  // Galat dari server (mis. 409/422) juga ditampilkan di form, bukan hanya toast.
  const [serverError, setServerError] = useState<string | null>(null);
  const editing = item !== null;
  // Akun & satuan terkunci setelah ada transaksi (lihat updateInvestment).
  const locked = editing && item.transactionCount > 0;
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema), values: defaults(item, accounts) });
  const assetClass = useWatch({ control, name: "assetClass" });

  const selectable = accounts.filter((a) => !a.archived || a.id === item?.accountId);

  async function onSubmit(v: Values) {
    setServerError(null);
    const common = {
      assetClass: v.assetClass,
      symbol: v.symbol.trim() || null,
      name: v.name.trim(),
      notes: v.notes.trim() || null,
    };
    try {
      if (item) {
        await apiFetch(`/api/v1/investments/${item.id}`, {
          method: "PATCH",
          body: { ...common, ...(locked ? {} : { accountId: v.accountId, unit: v.unit || DEFAULT_UNIT[v.assetClass] }) },
        });
        toast.success("Perubahan disimpan.");
      } else {
        await apiFetch("/api/v1/investments", {
          method: "POST",
          body: { ...common, accountId: v.accountId, unit: v.unit || null },
        });
        toast.success("Aset ditambahkan.");
      }
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Gagal menyimpan.";
      setServerError(message);
      toast.error(message);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Ubah aset" : "Tambah aset"}</DialogTitle>
          <DialogDescription>
            Aset disimpan di akun investasi (broker/RDN) dan memakai mata uang akun tersebut. Transaksi beli, jual, dan
            dividen dicatat setelah aset dibuat.
          </DialogDescription>
        </DialogHeader>
        <form id="investment-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          <FormField
            id="inv-account"
            label="Akun investasi"
            error={errors.accountId?.message}
            hint={locked ? "Terkunci karena sudah ada transaksi." : undefined}
          >
            {(f) => (
              <NativeSelect {...f} disabled={locked} {...register("accountId")}>
                <option value="">Pilih akun…</option>
                {selectable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.currency}){a.archived ? " (diarsipkan)" : ""}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="inv-class" label="Kelas aset" error={errors.assetClass?.message}>
              {(f) => (
                <NativeSelect {...f} {...register("assetClass")}>
                  {ASSET_CLASSES.map((c) => (
                    <option key={c} value={c}>
                      {ASSET_CLASS_LABELS[c]}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField
              id="inv-unit"
              label="Satuan"
              hint={locked ? "Terkunci karena sudah ada transaksi." : undefined}
            >
              {(f) => (
                <NativeSelect {...f} disabled={locked} {...register("unit")}>
                  <option value="">Bawaan ({ASSET_UNIT_LABELS[DEFAULT_UNIT[assetClass]]})</option>
                  {ASSET_UNITS.map((u) => (
                    <option key={u} value={u}>
                      {ASSET_UNIT_LABELS[u]}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="inv-name" label="Nama aset" error={errors.name?.message}>
              {(f) => <Input {...f} autoFocus placeholder="mis. Bank Central Asia" {...register("name")} />}
            </FormField>
            <FormField id="inv-symbol" label="Simbol (opsional)" error={errors.symbol?.message}>
              {(f) => <Input {...f} placeholder="mis. BBCA" className="uppercase" {...register("symbol")} />}
            </FormField>
          </div>
          <FormField id="inv-notes" label="Catatan (opsional)" error={errors.notes?.message}>
            {(f) => <Textarea {...f} rows={2} {...register("notes")} />}
          </FormField>
          {serverError ? (
            <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
              {serverError}
            </p>
          ) : null}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Batal
          </Button>
          <Button type="submit" form="investment-form" disabled={isSubmitting}>
            {isSubmitting ? "Menyimpan…" : "Simpan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
