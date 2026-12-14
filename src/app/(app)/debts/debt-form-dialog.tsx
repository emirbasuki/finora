"use client";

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
import { addMonths, isDateOnly, today } from "@/lib/dates";
import { DEBT_KIND_LABELS } from "@/lib/finance-labels";
import { parseMoneyInput } from "@/lib/money";
import { moneyToInput } from "@/lib/money-form";
import type { DebtView } from "@/server/modules/debts/debts.service";
import { LIABILITY_ACCOUNT_TYPES, type DebtAccount } from "./debt-types";

function parseAmount(value: string): string | null {
  try {
    const m = parseMoneyInput(value);
    return m.isZero() || m.isNegative() ? null : m.toFixed();
  } catch {
    return null;
  }
}

/** "12,5" atau "12.5" → "12.5"; kosong → null; tidak valid → undefined. */
function parseRate(value: string): string | null | undefined {
  const text = value.trim().replace(",", ".");
  if (!text) return null;
  return /^\d{1,3}(\.\d{1,4})?$/.test(text) && Number(text) <= 100 ? text : undefined;
}

const schema = z
  .object({
    kind: z.enum(["PAYABLE", "RECEIVABLE"]),
    counterparty: z.string().trim().min(1, "Nama pihak wajib diisi").max(100, "Maksimal 100 karakter"),
    description: z.string().max(2000, "Maksimal 2000 karakter"),
    principal: z.string(),
    interestRate: z.string(),
    startDate: z.string(),
    dueDate: z.string(),
    disbursementAccountId: z.string(),
    scheduleMode: z.enum(["NONE", "FLAT"]),
    count: z.string(),
    firstDueDate: z.string(),
  })
  .superRefine((v, ctx) => {
    if (!parseAmount(v.principal)) ctx.addIssue({ code: "custom", path: ["principal"], message: "Pokok harus lebih dari 0" });
    if (parseRate(v.interestRate) === undefined) {
      ctx.addIssue({ code: "custom", path: ["interestRate"], message: "Bunga 0–100 (maks. 4 desimal), mis. 12,5" });
    }
    if (!isDateOnly(v.startDate)) ctx.addIssue({ code: "custom", path: ["startDate"], message: "Tanggal tidak valid" });
    if (v.dueDate && !isDateOnly(v.dueDate)) ctx.addIssue({ code: "custom", path: ["dueDate"], message: "Tanggal tidak valid" });
    if (v.dueDate && isDateOnly(v.dueDate) && isDateOnly(v.startDate) && v.dueDate < v.startDate) {
      ctx.addIssue({ code: "custom", path: ["dueDate"], message: "Jatuh tempo tidak boleh sebelum tanggal mulai" });
    }
    if (v.scheduleMode === "FLAT") {
      const n = Number(v.count);
      if (!Number.isInteger(n) || n < 1 || n > 360) {
        ctx.addIssue({ code: "custom", path: ["count"], message: "Jumlah cicilan 1–360" });
      }
      if (!isDateOnly(v.firstDueDate)) ctx.addIssue({ code: "custom", path: ["firstDueDate"], message: "Tanggal tidak valid" });
      else if (isDateOnly(v.startDate) && v.firstDueDate < v.startDate) {
        ctx.addIssue({ code: "custom", path: ["firstDueDate"], message: "Tidak boleh sebelum tanggal mulai" });
      }
    }
  });
type Values = z.infer<typeof schema>;

function defaults(item: DebtView | null): Values {
  const start = item?.startDate ?? today();
  return {
    kind: item?.kind ?? "PAYABLE",
    counterparty: item?.counterparty ?? "",
    description: item?.description ?? "",
    principal: item ? moneyToInput(item.principal) : "",
    interestRate: item?.interestRate ? item.interestRate.replace(/\.?0+$/, "").replace(".", ",") : "",
    startDate: start,
    dueDate: item?.dueDate ?? "",
    disbursementAccountId: item?.accountId ?? "",
    scheduleMode: "NONE",
    count: "12",
    firstDueDate: addMonths(start, 1),
  };
}

type Props = { open: boolean; onOpenChange: (open: boolean) => void; item: DebtView | null; accounts: DebtAccount[] };

export function DebtFormDialog({ open, onOpenChange, item, accounts }: Props) {
  const router = useRouter();
  const editing = item !== null;
  // Setelah ada pembayaran, pokok/tanggal mulai/akun pencairan terkunci (lihat updateDebt).
  const locked = editing && !item.deletable;
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema), values: defaults(item) });
  const kind = useWatch({ control, name: "kind" });
  const scheduleMode = useWatch({ control, name: "scheduleMode" });
  const payable = kind === "PAYABLE";

  async function onSubmit(v: Values) {
    const common = {
      counterparty: v.counterparty.trim(),
      description: v.description.trim() || null,
      interestRate: parseRate(v.interestRate) ?? null,
      dueDate: v.dueDate || null,
    };
    try {
      if (item) {
        await apiFetch(`/api/v1/debts/${item.id}`, {
          method: "PATCH",
          body: {
            ...common,
            ...(locked
              ? {}
              : {
                  principal: parseAmount(v.principal)!,
                  startDate: v.startDate,
                  disbursementAccountId: v.disbursementAccountId || null,
                }),
          },
        });
        toast.success("Perubahan disimpan.");
      } else {
        await apiFetch("/api/v1/debts", {
          method: "POST",
          body: {
            ...common,
            kind: v.kind,
            principal: parseAmount(v.principal)!,
            startDate: v.startDate,
            disbursementAccountId: v.disbursementAccountId || null,
            schedule:
              v.scheduleMode === "FLAT" ? { type: "FLAT", count: Number(v.count), firstDueDate: v.firstDueDate } : null,
          },
        });
        toast.success(payable ? "Utang dicatat." : "Piutang dicatat.");
      }
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan.");
    }
  }

  const selectable = accounts.filter(
    (a) => (!a.archived && !LIABILITY_ACCOUNT_TYPES.includes(a.type)) || a.id === item?.accountId,
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Ubah utang/piutang" : "Tambah utang/piutang"}</DialogTitle>
          <DialogDescription>
            Utang = uang yang kamu pinjam. Piutang = uang yang kamu pinjamkan ke orang lain.
          </DialogDescription>
        </DialogHeader>
        <form id="debt-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="debt-kind" label="Jenis">
              {(f) => (
                <NativeSelect {...f} disabled={editing} {...register("kind")}>
                  <option value="PAYABLE">{DEBT_KIND_LABELS.PAYABLE} (saya berutang)</option>
                  <option value="RECEIVABLE">{DEBT_KIND_LABELS.RECEIVABLE} (orang berutang ke saya)</option>
                </NativeSelect>
              )}
            </FormField>
            <FormField id="debt-party" label={payable ? "Pemberi pinjaman" : "Peminjam"} error={errors.counterparty?.message}>
              {(f) => <Input {...f} autoFocus placeholder={payable ? "mis. Bank ABC (KTA)" : "mis. Budi"} {...register("counterparty")} />}
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="debt-principal"
              label="Pokok"
              error={errors.principal?.message}
              hint={locked ? "Terkunci karena sudah ada pembayaran." : undefined}
            >
              {(f) => <Input {...f} inputMode="decimal" disabled={locked} placeholder="mis. 10.000.000" {...register("principal")} />}
            </FormField>
            <FormField id="debt-rate" label="Bunga per tahun, % (opsional)" error={errors.interestRate?.message}>
              {(f) => <Input {...f} inputMode="decimal" placeholder="mis. 12,5" {...register("interestRate")} />}
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="debt-start" label="Tanggal mulai" error={errors.startDate?.message}>
              {(f) => <Input {...f} type="date" disabled={locked} {...register("startDate")} />}
            </FormField>
            <FormField id="debt-due" label="Jatuh tempo (opsional)" error={errors.dueDate?.message}>
              {(f) => <Input {...f} type="date" {...register("dueDate")} />}
            </FormField>
          </div>
          <FormField
            id="debt-account"
            label={payable ? "Uang pinjaman masuk ke akun (opsional)" : "Uang pinjaman keluar dari akun (opsional)"}
            hint={
              payable
                ? "Dipilih = saldo akun bertambah sebesar pokok pada tanggal mulai. Kosongkan untuk utang lama yang uangnya sudah terpakai."
                : "Dipilih = saldo akun berkurang sebesar pokok pada tanggal mulai. Kosongkan bila pencatatan saja."
            }
          >
            {(f) => (
              <NativeSelect {...f} disabled={locked} {...register("disbursementAccountId")}>
                <option value="">Tanpa pencatatan arus kas</option>
                {selectable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.currency}){a.archived ? " (diarsipkan)" : ""}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>

          {!editing ? (
            <fieldset className="space-y-3 rounded-lg border p-3">
              <legend className="px-1 text-sm font-medium">Jadwal cicilan</legend>
              <FormField id="debt-schedule" label="Jadwal">
                {(f) => (
                  <NativeSelect {...f} {...register("scheduleMode")}>
                    <option value="NONE">Tanpa jadwal (bayar kapan saja)</option>
                    <option value="FLAT">Cicilan flat bulanan</option>
                  </NativeSelect>
                )}
              </FormField>
              {scheduleMode === "FLAT" ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField id="debt-count" label="Jumlah cicilan" error={errors.count?.message}>
                    {(f) => <Input {...f} inputMode="numeric" {...register("count")} />}
                  </FormField>
                  <FormField id="debt-first" label="Cicilan pertama" error={errors.firstDueDate?.message}>
                    {(f) => <Input {...f} type="date" {...register("firstDueDate")} />}
                  </FormField>
                  <p className="text-xs text-muted-foreground sm:col-span-2">
                    Cicilan = pokok ÷ jumlah + pokok × bunga ÷ 12. Cicilan terakhir menyerap selisih pembulatan. Jadwal
                    manual bisa diatur dari halaman detail.
                  </p>
                </div>
              ) : null}
            </fieldset>
          ) : null}

          <FormField id="debt-desc" label="Catatan (opsional)" error={errors.description?.message}>
            {(f) => <Textarea {...f} rows={2} {...register("description")} />}
          </FormField>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Batal
          </Button>
          <Button type="submit" form="debt-form" disabled={isSubmitting}>
            {isSubmitting ? "Menyimpan…" : "Simpan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
