"use client";

import { useRouter } from "next/navigation";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Plus, Trash2 } from "lucide-react";
import { z } from "zod";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/shared/form-field";
import { NativeSelect } from "@/components/shared/native-select";
import { apiFetch } from "@/lib/api-client";
import { addMonths, isDateOnly } from "@/lib/dates";
import { parseMoneyInput } from "@/lib/money";
import { moneyToInput } from "@/lib/money-form";
import type { DebtView } from "@/server/modules/debts/debts.service";

function parseAmount(value: string): string | null {
  try {
    const m = parseMoneyInput(value);
    return m.isZero() || m.isNegative() ? null : m.toFixed();
  } catch {
    return null;
  }
}

const schema = z
  .object({
    mode: z.enum(["FLAT", "MANUAL"]),
    count: z.string(),
    firstDueDate: z.string(),
    items: z.array(z.object({ dueDate: z.string(), amount: z.string() })),
  })
  .superRefine((v, ctx) => {
    if (v.mode === "FLAT") {
      const n = Number(v.count);
      if (!Number.isInteger(n) || n < 1 || n > 360) ctx.addIssue({ code: "custom", path: ["count"], message: "Jumlah cicilan 1–360" });
      if (!isDateOnly(v.firstDueDate)) ctx.addIssue({ code: "custom", path: ["firstDueDate"], message: "Tanggal tidak valid" });
      return;
    }
    if (v.items.length === 0) ctx.addIssue({ code: "custom", path: ["items"], message: "Minimal 1 cicilan" });
    v.items.forEach((item, i) => {
      if (!isDateOnly(item.dueDate)) ctx.addIssue({ code: "custom", path: ["items", i, "dueDate"], message: "Tanggal tidak valid" });
      if (!parseAmount(item.amount)) ctx.addIssue({ code: "custom", path: ["items", i, "amount"], message: "Nominal > 0" });
    });
  });
type Values = z.infer<typeof schema>;

type Props = { open: boolean; onOpenChange: (open: boolean) => void; debt: DebtView };

export function ScheduleDialog({ open, onOpenChange, debt }: Props) {
  const router = useRouter();
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      mode: "FLAT",
      count: String(debt.installments.length || 12),
      firstDueDate: debt.installments[0]?.dueDate ?? addMonths(debt.startDate, 1),
      items: debt.installments.length
        ? debt.installments.map((i) => ({ dueDate: i.dueDate, amount: moneyToInput(i.amount) }))
        : [{ dueDate: addMonths(debt.startDate, 1), amount: "" }],
    },
  });
  const { fields, append, remove } = useFieldArray({ control, name: "items" });
  const mode = useWatch({ control, name: "mode" });

  async function onSubmit(v: Values) {
    const body =
      v.mode === "FLAT"
        ? { type: "FLAT", count: Number(v.count), firstDueDate: v.firstDueDate }
        : { type: "MANUAL", items: v.items.map((i) => ({ dueDate: i.dueDate, amount: parseAmount(i.amount)! })) };
    try {
      await apiFetch(`/api/v1/debts/${debt.id}/installments`, { method: "PUT", body });
      toast.success("Jadwal cicilan disimpan.");
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan.");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Atur jadwal cicilan</DialogTitle>
          <DialogDescription>Mengganti seluruh jadwal. Tidak bisa dilakukan setelah ada pembayaran yang tertaut ke cicilan.</DialogDescription>
        </DialogHeader>
        <form id="schedule-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          <FormField id="sch-mode" label="Jenis jadwal">
            {(f) => (
              <NativeSelect {...f} {...register("mode")}>
                <option value="FLAT">Flat bulanan (dihitung otomatis)</option>
                <option value="MANUAL">Manual (isi sendiri)</option>
              </NativeSelect>
            )}
          </FormField>
          {mode === "FLAT" ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="sch-count" label="Jumlah cicilan" error={errors.count?.message}>
                {(f) => <Input {...f} inputMode="numeric" {...register("count")} />}
              </FormField>
              <FormField id="sch-first" label="Cicilan pertama" error={errors.firstDueDate?.message}>
                {(f) => <Input {...f} type="date" {...register("firstDueDate")} />}
              </FormField>
              <p className="text-xs text-muted-foreground sm:col-span-2">
                Cicilan = pokok ÷ jumlah + pokok × bunga ÷ 12 ({debt.interestRate ? `bunga ${debt.interestRate}%/tahun` : "tanpa bunga"}).
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {fields.map((field, index) => (
                <div key={field.id} className="grid grid-cols-[1fr_1fr_auto] items-start gap-2">
                  <FormField id={`sch-date-${index}`} label={`Jatuh tempo ke-${index + 1}`} error={errors.items?.[index]?.dueDate?.message}>
                    {(f) => <Input {...f} type="date" {...register(`items.${index}.dueDate`)} />}
                  </FormField>
                  <FormField id={`sch-amount-${index}`} label="Nominal" error={errors.items?.[index]?.amount?.message}>
                    {(f) => <Input {...f} inputMode="decimal" {...register(`items.${index}.amount`)} />}
                  </FormField>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="mt-6"
                    aria-label={`Hapus cicilan ke-${index + 1}`}
                    onClick={() => remove(index)}
                    disabled={fields.length === 1}
                  >
                    <Trash2 />
                  </Button>
                </div>
              ))}
              {errors.items?.message ? <p className="text-sm text-destructive">{errors.items.message}</p> : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={fields.length >= 360}
                onClick={() => append({ dueDate: addMonths(debt.startDate, fields.length + 1), amount: "" })}
              >
                <Plus /> Tambah cicilan
              </Button>
            </div>
          )}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Batal
          </Button>
          <Button type="submit" form="schedule-form" disabled={isSubmitting}>
            {isSubmitting ? "Menyimpan…" : "Simpan jadwal"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
