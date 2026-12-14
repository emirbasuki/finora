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
import { isDateOnly, today } from "@/lib/dates";
import { parseMoneyInput } from "@/lib/money";
import type { GoalView } from "@/server/modules/goals/goals.service";
import type { GoalAccount } from "./goal-form-dialog";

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
    amount: z.string(),
    date: z.string(),
    notes: z.string().max(500, "Maksimal 500 karakter"),
    withTransfer: z.boolean(),
    counterAccountId: z.string(),
  })
  .superRefine((v, ctx) => {
    if (!parseAmount(v.amount)) ctx.addIssue({ code: "custom", path: ["amount"], message: "Nominal harus lebih dari 0" });
    if (!isDateOnly(v.date)) ctx.addIssue({ code: "custom", path: ["date"], message: "Tanggal tidak valid" });
    if (v.withTransfer && !v.counterAccountId) ctx.addIssue({ code: "custom", path: ["counterAccountId"], message: "Pilih akun" });
  });
type Values = z.infer<typeof schema>;

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  goal: GoalView;
  direction: "DEPOSIT" | "WITHDRAWAL";
  accounts: GoalAccount[];
};

export function ContributionDialog({ open, onOpenChange, goal, direction, accounts }: Props) {
  const router = useRouter();
  const deposit = direction === "DEPOSIT";
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { amount: "", date: today(), notes: "", withTransfer: false, counterAccountId: "" },
  });
  const withTransfer = useWatch({ control, name: "withTransfer" });
  const canTransfer = goal.linkedAccountId !== null;
  const counters = accounts.filter((a) => !a.archived && a.id !== goal.linkedAccountId);

  async function onSubmit(v: Values) {
    try {
      await apiFetch(`/api/v1/goals/${goal.id}/contributions`, {
        method: "POST",
        body: {
          direction,
          amount: parseAmount(v.amount)!,
          date: v.date,
          notes: v.notes.trim() || null,
          withTransfer: v.withTransfer,
          counterAccountId: v.withTransfer ? v.counterAccountId : null,
        },
      });
      toast.success(deposit ? "Setoran dicatat." : "Penarikan dicatat.");
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan.");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {deposit ? "Setor ke" : "Tarik dari"} {goal.name}
          </DialogTitle>
          <DialogDescription>
            {deposit ? "Catat dana yang kamu sisihkan untuk tujuan ini." : "Catat dana yang diambil dari tujuan ini."}
          </DialogDescription>
        </DialogHeader>
        <form id="contribution-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="con-amount" label={`Nominal (${goal.currency})`} error={errors.amount?.message}>
              {(f) => <Input {...f} inputMode="decimal" autoFocus placeholder="mis. 500.000" {...register("amount")} />}
            </FormField>
            <FormField id="con-date" label="Tanggal" error={errors.date?.message}>
              {(f) => <Input {...f} type="date" {...register("date")} />}
            </FormField>
          </div>
          <FormField id="con-notes" label="Catatan (opsional)" error={errors.notes?.message}>
            {(f) => <Input {...f} {...register("notes")} />}
          </FormField>

          {canTransfer ? (
            <div className="space-y-3 rounded-lg border p-3">
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5 size-4 accent-primary" {...register("withTransfer")} />
                <span>
                  Ikut pindahkan saldo antar akun
                  <span className="block text-xs text-muted-foreground">
                    Dibuat transfer {deposit ? "ke" : "dari"} {goal.linkedAccountName}. Bila tidak dicentang, hanya pencatatan
                    progres tanpa mengubah saldo akun.
                  </span>
                </span>
              </label>
              {withTransfer ? (
                <FormField id="con-counter" label={deposit ? "Dari akun" : "Ke akun"} error={errors.counterAccountId?.message}>
                  {(f) => (
                    <NativeSelect {...f} {...register("counterAccountId")}>
                      <option value="">Pilih akun…</option>
                      {counters.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </NativeSelect>
                  )}
                </FormField>
              ) : null}
            </div>
          ) : null}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Batal
          </Button>
          <Button type="submit" form="contribution-form" disabled={isSubmitting}>
            {isSubmitting ? "Menyimpan…" : deposit ? "Setor" : "Tarik"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
