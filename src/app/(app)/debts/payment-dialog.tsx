"use client";

import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/shared/form-field";
import { NativeSelect } from "@/components/shared/native-select";
import { apiFetch } from "@/lib/api-client";
import { formatDate, isDateOnly, today } from "@/lib/dates";
import { formatMoney, money, parseMoneyInput } from "@/lib/money";
import { moneyToInput } from "@/lib/money-form";
import { suggestPaymentSplit } from "@/server/modules/debts/debts.calculations";
import type { DebtView } from "@/server/modules/debts/debts.service";
import { LIABILITY_ACCOUNT_TYPES, type DebtAccount } from "./debt-types";

/** Kosong = 0; tidak valid/negatif = null. */
function parseOptionalAmount(value: string): string | null {
  if (!value.trim()) return "0";
  try {
    const m = parseMoneyInput(value);
    return m.isNegative() ? null : m.toFixed();
  } catch {
    return null;
  }
}

const schema = z
  .object({
    accountId: z.string().min(1, "Pilih akun"),
    paymentDate: z.string(),
    principalAmount: z.string(),
    interestAmount: z.string(),
    installmentId: z.string(),
    notes: z.string().max(500, "Maksimal 500 karakter"),
  })
  .superRefine((v, ctx) => {
    if (!isDateOnly(v.paymentDate)) ctx.addIssue({ code: "custom", path: ["paymentDate"], message: "Tanggal tidak valid" });
    const principal = parseOptionalAmount(v.principalAmount);
    const interest = parseOptionalAmount(v.interestAmount);
    if (principal === null) ctx.addIssue({ code: "custom", path: ["principalAmount"], message: "Nominal tidak valid" });
    if (interest === null) ctx.addIssue({ code: "custom", path: ["interestAmount"], message: "Nominal tidak valid" });
    if (principal !== null && interest !== null && money(principal).isZero() && money(interest).isZero()) {
      ctx.addIssue({ code: "custom", path: ["principalAmount"], message: "Isi pokok atau bunga (total harus lebih dari 0)" });
    }
  });
type Values = z.infer<typeof schema>;

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  debt: DebtView;
  accounts: DebtAccount[];
  /** Cicilan yang dipilih awal (dari tombol "Bayar" di jadwal). */
  installmentId?: string | null;
};

export function PaymentDialog({ open, onOpenChange, debt, accounts, installmentId }: Props) {
  const router = useRouter();
  const payable = debt.kind === "PAYABLE";
  // Akun harus aktif dan bermata uang sama; kartu kredit/paylater boleh dipakai membayar.
  const selectable = accounts.filter((a) => !a.archived && a.currency === debt.currency);
  const initialInstallment = debt.installments.find((i) => i.id === installmentId) ?? null;

  const {
    register,
    handleSubmit,
    setValue,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      accountId: debt.accountId && selectable.some((a) => a.id === debt.accountId) ? debt.accountId : "",
      paymentDate: today() < debt.startDate ? debt.startDate : today(),
      principalAmount: "",
      interestAmount: "",
      installmentId: initialInstallment?.id ?? "",
      notes: "",
    },
  });

  function suggest(id: string) {
    const installment = debt.installments.find((i) => i.id === id);
    if (!installment) return;
    const outstanding = money(installment.amount).minus(money(installment.paidAmount));
    if (outstanding.lte(0)) return;
    const split = suggestPaymentSplit({
      installmentAmount: outstanding,
      principal: debt.principal,
      interestRatePct: debt.interestRate,
      remaining: debt.remaining,
      currency: debt.currency,
    });
    setValue("principalAmount", split.principal.isZero() ? "" : moneyToInput(split.principal.toFixed(4)));
    setValue("interestAmount", split.interest.isZero() ? "" : moneyToInput(split.interest.toFixed(4)));
  }

  async function onSubmit(v: Values) {
    try {
      await apiFetch(`/api/v1/debts/${debt.id}/payments`, {
        method: "POST",
        body: {
          accountId: v.accountId,
          paymentDate: v.paymentDate,
          principalAmount: parseOptionalAmount(v.principalAmount)!,
          interestAmount: parseOptionalAmount(v.interestAmount)!,
          installmentId: v.installmentId || null,
          notes: v.notes.trim() || null,
        },
      });
      toast.success(payable ? "Pembayaran dicatat." : "Penerimaan dicatat.");
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan.");
    }
  }

  const openInstallments = debt.installments.filter((i) => i.status !== "PAID" || i.id === initialInstallment?.id);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{payable ? "Catat pembayaran" : "Catat penerimaan"}</DialogTitle>
          <DialogDescription>
            {debt.counterparty}. Sisa pokok {formatMoney(debt.remaining, { currency: debt.currency })}. Pokok tidak dihitung
            sebagai {payable ? "pengeluaran" : "pemasukan"}; hanya bunga yang dicatat sebagai {payable ? "pengeluaran" : "pemasukan"}.
          </DialogDescription>
        </DialogHeader>
        <form id="payment-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          {openInstallments.length > 0 ? (
            <FormField id="pay-installment" label="Untuk cicilan (opsional)">
              {(f) => (
                <NativeSelect
                  {...f}
                  {...register("installmentId", { onChange: (e) => suggest((e.target as HTMLSelectElement).value) })}
                >
                  <option value="">Bukan cicilan tertentu</option>
                  {openInstallments.map((i) => (
                    <option key={i.id} value={i.id}>
                      Ke-{i.sequence} · {formatDate(i.dueDate)} · {formatMoney(i.amount, { currency: debt.currency })}
                      {i.status === "OVERDUE" ? " (terlambat)" : ""}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
          ) : null}
          <FormField id="pay-account" label={payable ? "Dibayar dari akun" : "Diterima di akun"} error={errors.accountId?.message}>
            {(f) => (
              <NativeSelect {...f} {...register("accountId")}>
                <option value="">Pilih akun…</option>
                {selectable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {LIABILITY_ACCOUNT_TYPES.includes(a.type) ? " (liabilitas)" : ""}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="pay-principal" label={`Pokok (${debt.currency})`} error={errors.principalAmount?.message}>
              {(f) => <Input {...f} inputMode="decimal" placeholder="0" {...register("principalAmount")} />}
            </FormField>
            <FormField id="pay-interest" label={`Bunga (${debt.currency})`} error={errors.interestAmount?.message}>
              {(f) => <Input {...f} inputMode="decimal" placeholder="0" {...register("interestAmount")} />}
            </FormField>
          </div>
          {debt.interestRate && debt.installments.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const id = getValues("installmentId") || openInstallments[0]?.id;
                if (id) {
                  setValue("installmentId", id);
                  suggest(id);
                }
              }}
            >
              Isi dari jadwal
            </Button>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="pay-date" label="Tanggal" error={errors.paymentDate?.message}>
              {(f) => <Input {...f} type="date" {...register("paymentDate")} />}
            </FormField>
            <FormField id="pay-notes" label="Catatan (opsional)" error={errors.notes?.message}>
              {(f) => <Input {...f} {...register("notes")} />}
            </FormField>
          </div>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Batal
          </Button>
          <Button type="submit" form="payment-form" disabled={isSubmitting}>
            {isSubmitting ? "Menyimpan…" : "Simpan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
