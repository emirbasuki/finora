"use client";

import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/shared/form-field";
import { NativeSelect } from "@/components/shared/native-select";
import { apiFetch } from "@/lib/api-client";
import { today } from "@/lib/dates";
import { ACCOUNT_TYPE_LABELS, ACCOUNT_TYPE_ORDER } from "@/lib/finance-labels";
import { zMoneyField } from "@/lib/money-form";
import type { AccountView } from "@/server/modules/accounts/accounts.service";

const LIABILITY = new Set(["CREDIT_CARD", "PAYLATER"]);

const schema = z.object({
  name: z.string().trim().min(1, "Nama wajib diisi").max(100, "Maksimal 100 karakter"),
  type: z.string().min(1),
  institution: z.string().trim().max(100, "Maksimal 100 karakter"),
  isLiquid: z.boolean(),
  includeInNetWorth: z.boolean(),
  openingBalance: zMoneyField({ allowNegative: true, allowZero: true, optional: true }),
  openingDate: z.string(),
});
type FormInput = z.input<typeof schema>;
type FormOutput = z.output<typeof schema>;

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Ada = mode edit. */
  account?: AccountView | null;
};

export function AccountFormDialog({ open, onOpenChange, account }: Props) {
  const router = useRouter();
  const editing = Boolean(account);
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<FormInput, unknown, FormOutput>({
    resolver: zodResolver(schema),
    values: {
      name: account?.name ?? "",
      type: account?.type ?? "BANK",
      institution: account?.institution ?? "",
      isLiquid: account?.isLiquid ?? true,
      includeInNetWorth: account?.includeInNetWorth ?? true,
      openingBalance: "",
      openingDate: today(),
    },
  });
  const type = useWatch({ control, name: "type" });
  const isLiability = LIABILITY.has(type);

  async function onSubmit(v: FormOutput) {
    const base = {
      name: v.name,
      type: v.type,
      institution: v.institution || null,
      isLiquid: isLiability ? false : v.isLiquid,
      includeInNetWorth: v.includeInNetWorth,
    };
    try {
      if (account) {
        await apiFetch(`/api/v1/accounts/${account.id}`, { method: "PATCH", body: base });
        toast.success("Akun diperbarui.");
      } else {
        // Kartu kredit: pengguna mengetik tagihan sebagai angka positif → disimpan negatif.
        let opening = v.openingBalance;
        if (opening && isLiability && !opening.startsWith("-")) opening = `-${opening}`;
        await apiFetch("/api/v1/accounts", {
          method: "POST",
          body: { ...base, ...(opening ? { openingBalance: opening, openingDate: v.openingDate } : {}) },
        });
        toast.success("Akun dibuat.");
      }
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan akun.");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{editing ? "Ubah akun" : "Tambah akun"}</DialogTitle>
          <DialogDescription>
            {editing
              ? "Saldo tidak diubah di sini. Gunakan Rekonsiliasi untuk mencocokkan saldo."
              : "Rekening bank, e-wallet, dompet tunai, atau kartu kredit."}
          </DialogDescription>
        </DialogHeader>
        <form id="account-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          <FormField id="acc-name" label="Nama" error={errors.name?.message}>
            {(f) => <Input {...f} placeholder="mis. BCA, GoPay" autoFocus {...register("name")} />}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="acc-type" label="Jenis">
              {(f) => (
                <NativeSelect {...f} {...register("type")}>
                  {ACCOUNT_TYPE_ORDER.map((t) => (
                    <option key={t} value={t}>
                      {ACCOUNT_TYPE_LABELS[t]}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField id="acc-inst" label="Institusi (opsional)" error={errors.institution?.message}>
              {(f) => <Input {...f} placeholder="mis. Bank Central Asia" {...register("institution")} />}
            </FormField>
          </div>

          {!editing ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                id="acc-opening"
                label={isLiability ? "Tagihan saat ini" : "Saldo saat ini"}
                error={errors.openingBalance?.message}
                hint={isLiability ? "Isi tagihan yang belum dibayar (angka positif)." : "Boleh dikosongkan."}
              >
                {(f) => <Input {...f} inputMode="decimal" placeholder="0" {...register("openingBalance")} />}
              </FormField>
              <FormField id="acc-opening-date" label="Per tanggal">
                {(f) => <Input {...f} type="date" max={today()} {...register("openingDate")} />}
              </FormField>
            </div>
          ) : null}

          <fieldset className="space-y-2">
            <legend className="sr-only">Opsi</legend>
            {!isLiability ? (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5 size-4 accent-primary" {...register("isLiquid")} />
                <span>
                  Dana likuid
                  <span className="block text-xs text-muted-foreground">Dihitung sebagai dana darurat (bisa dipakai segera).</span>
                </span>
              </label>
            ) : null}
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 size-4 accent-primary" {...register("includeInNetWorth")} />
              <span>
                Masuk perhitungan kekayaan bersih
              </span>
            </label>
          </fieldset>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Batal
          </Button>
          <Button type="submit" form="account-form" disabled={isSubmitting}>
            {isSubmitting ? "Menyimpan…" : "Simpan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
