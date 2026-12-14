"use client";

import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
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
import { isDateOnly } from "@/lib/dates";
import { parseMoneyInput } from "@/lib/money";
import { moneyToInput } from "@/lib/money-form";
import type { GoalView } from "@/server/modules/goals/goals.service";

export type GoalAccount = { id: string; name: string; archived: boolean };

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
    name: z.string().trim().min(1, "Nama wajib diisi").max(100, "Maksimal 100 karakter"),
    targetAmount: z.string(),
    deadline: z.string(),
    description: z.string().max(2000, "Maksimal 2000 karakter"),
    linkedAccountId: z.string(),
  })
  .superRefine((v, ctx) => {
    if (!parseAmount(v.targetAmount)) ctx.addIssue({ code: "custom", path: ["targetAmount"], message: "Target harus lebih dari 0" });
    if (v.deadline && !isDateOnly(v.deadline)) ctx.addIssue({ code: "custom", path: ["deadline"], message: "Tanggal tidak valid" });
  });
type Values = z.infer<typeof schema>;

function defaults(item: GoalView | null): Values {
  return {
    name: item?.name ?? "",
    targetAmount: item ? moneyToInput(item.targetAmount) : "",
    deadline: item?.deadline ?? "",
    description: item?.description ?? "",
    linkedAccountId: item?.linkedAccountId ?? "",
  };
}

type Props = { open: boolean; onOpenChange: (open: boolean) => void; item: GoalView | null; accounts: GoalAccount[] };

export function GoalFormDialog({ open, onOpenChange, item, accounts }: Props) {
  const router = useRouter();
  const editing = item !== null;
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema), values: defaults(item) });

  async function onSubmit(v: Values) {
    const body = {
      name: v.name.trim(),
      targetAmount: parseAmount(v.targetAmount)!,
      deadline: v.deadline || null,
      description: v.description.trim() || null,
      linkedAccountId: v.linkedAccountId || null,
    };
    try {
      if (item) {
        await apiFetch(`/api/v1/goals/${item.id}`, { method: "PATCH", body });
        toast.success("Tujuan diperbarui.");
      } else {
        await apiFetch("/api/v1/goals", { method: "POST", body });
        toast.success("Tujuan dibuat.");
      }
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan.");
    }
  }

  const selectable = accounts.filter((a) => !a.archived || a.id === item?.linkedAccountId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{editing ? "Ubah tujuan" : "Tambah tujuan tabungan"}</DialogTitle>
          <DialogDescription>Tentukan target dan tenggat; progres dihitung dari setoran yang kamu catat.</DialogDescription>
        </DialogHeader>
        <form id="goal-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          <FormField id="goal-name" label="Nama" error={errors.name?.message}>
            {(f) => <Input {...f} autoFocus placeholder="mis. Liburan Jepang" {...register("name")} />}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="goal-target" label="Target" error={errors.targetAmount?.message}>
              {(f) => <Input {...f} inputMode="decimal" placeholder="mis. 20.000.000" {...register("targetAmount")} />}
            </FormField>
            <FormField id="goal-deadline" label="Tenggat (opsional)" error={errors.deadline?.message}>
              {(f) => <Input {...f} type="date" {...register("deadline")} />}
            </FormField>
          </div>
          <FormField
            id="goal-account"
            label="Akun tertaut (opsional)"
            hint="Dipakai bila setoran/penarikan ingin ikut memindahkan saldo antar akun."
          >
            {(f) => (
              <NativeSelect {...f} {...register("linkedAccountId")}>
                <option value="">Tanpa akun tertaut</option>
                {selectable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.archived ? " (diarsipkan)" : ""}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField id="goal-desc" label="Catatan (opsional)" error={errors.description?.message}>
            {(f) => <Textarea {...f} rows={2} {...register("description")} />}
          </FormField>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Batal
          </Button>
          <Button type="submit" form="goal-form" disabled={isSubmitting}>
            {isSubmitting ? "Menyimpan…" : "Simpan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
