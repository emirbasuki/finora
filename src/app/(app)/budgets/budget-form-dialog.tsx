"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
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
import { isDateOnly, startOfMonth, today } from "@/lib/dates";
import { BUDGET_PERIOD_LABELS } from "@/lib/finance-labels";
import { formatMoney, parseMoneyInput, ZERO } from "@/lib/money";
import { moneyToInput } from "@/lib/money-form";
import type { BudgetProgress } from "@/server/modules/budgets/budgets.service";

export type FormCategory = {
  id: string;
  name: string;
  archived: boolean;
  children: { id: string; name: string; archived: boolean }[];
};

const PERIODS = ["MONTHLY", "WEEKLY", "CUSTOM"] as const;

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
    periodType: z.enum(PERIODS),
    startDate: z.string(),
    endDate: z.string(),
    amount: z.string(),
    alertThresholdPct: z.string(),
    isRepeating: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (!parseAmount(v.amount)) issue("amount", "Nominal harus lebih dari 0");
    if (!isDateOnly(v.startDate)) issue("startDate", "Tanggal tidak valid");
    else if (v.periodType === "MONTHLY" && Number(v.startDate.slice(8, 10)) > 28) {
      issue("startDate", "Budget bulanan mulai pada tanggal 1–28");
    }
    if (v.endDate && !isDateOnly(v.endDate)) issue("endDate", "Tanggal tidak valid");
    else if (v.periodType === "CUSTOM" && !v.endDate) issue("endDate", "Wajib diisi untuk periode khusus");
    else if (v.endDate && isDateOnly(v.startDate) && v.endDate < v.startDate) issue("endDate", "Sebelum tanggal mulai");
    if (v.alertThresholdPct) {
      const n = Number(v.alertThresholdPct);
      if (!Number.isInteger(n) || n < 1 || n > 100) issue("alertThresholdPct", "Isi 1 sampai 100");
    }
  });
type Values = z.infer<typeof schema>;

function defaults(item: BudgetProgress | null): Values {
  if (!item) {
    return {
      name: "",
      periodType: "MONTHLY",
      startDate: startOfMonth(today()),
      endDate: "",
      amount: "",
      alertThresholdPct: "",
      isRepeating: true,
    };
  }
  return {
    name: item.name,
    periodType: item.periodType,
    startDate: item.startDate,
    endDate: item.endDate ?? "",
    amount: moneyToInput(item.amount),
    alertThresholdPct: String(item.alertThresholdPct),
    isRepeating: item.isRepeating,
  };
}

type Props = { open: boolean; onOpenChange: (open: boolean) => void; item: BudgetProgress | null; categories: FormCategory[] };

export function BudgetFormDialog({ open, onOpenChange, item, categories }: Props) {
  const router = useRouter();
  const editing = item !== null;
  // Kategori terpilih → batas khusus (teks; kosong = tanpa batas sendiri).
  const [selected, setSelected] = useState<Record<string, string>>(() =>
    Object.fromEntries((item?.categories ?? []).map((c) => [c.categoryId, c.limit ? moneyToInput(c.limit) : ""])),
  );
  const [categoryError, setCategoryError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema), values: defaults(item) });
  const [periodType, amount] = useWatch({ control, name: ["periodType", "amount"] });

  const keep = new Set((item?.categories ?? []).map((c) => c.categoryId));
  const visible = categories
    .map((c) => ({ ...c, children: c.children.filter((ch) => !ch.archived || keep.has(ch.id)) }))
    .filter((c) => !c.archived || keep.has(c.id) || c.children.length > 0);

  const limitSum = Object.values(selected).reduce((sum, v) => {
    const parsed = v ? parseAmount(v) : null;
    return parsed ? sum.plus(parsed) : sum;
  }, ZERO);
  const total = parseAmount(amount);
  const overAllocated = total !== null && limitSum.gt(total);

  function toggle(id: string, on: boolean) {
    setCategoryError(null);
    setSelected((cur) => {
      const next = { ...cur };
      if (on) next[id] = "";
      else delete next[id];
      return next;
    });
  }

  async function onSubmit(v: Values) {
    const ids = Object.keys(selected);
    if (ids.length === 0) {
      setCategoryError("Pilih minimal satu kategori");
      return;
    }
    const categoryPayload = [];
    for (const categoryId of ids) {
      const raw = selected[categoryId]!;
      if (raw.trim() === "") {
        categoryPayload.push({ categoryId, amount: null });
        continue;
      }
      const parsed = parseAmount(raw);
      if (!parsed) {
        setCategoryError("Batas kategori harus berupa nominal lebih dari 0, atau kosongkan");
        return;
      }
      categoryPayload.push({ categoryId, amount: parsed });
    }
    const body = {
      name: v.name.trim(),
      periodType: v.periodType,
      startDate: v.startDate,
      endDate: v.endDate || null,
      amount: parseAmount(v.amount)!,
      ...(v.alertThresholdPct ? { alertThresholdPct: Number(v.alertThresholdPct) } : {}),
      isRepeating: v.periodType === "CUSTOM" ? false : v.isRepeating,
      categories: categoryPayload,
    };
    try {
      if (item) {
        await apiFetch(`/api/v1/budgets/${item.id}`, { method: "PATCH", body });
        toast.success("Budget diperbarui.");
      } else {
        await apiFetch("/api/v1/budgets", { method: "POST", body });
        toast.success("Budget dibuat.");
      }
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan.");
    }
  }

  // Induk dan anak tidak boleh dipilih bersamaan (pengeluaran terhitung dobel).
  const parentOf = (childId: string) => visible.find((p) => p.children.some((ch) => ch.id === childId));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Ubah budget" : "Tambah budget"}</DialogTitle>
          <DialogDescription>
            Pengeluaran kategori terpilih (beserta subkategorinya) dihitung terhadap batas di tiap periode.
          </DialogDescription>
        </DialogHeader>

        <form id="budget-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          <FormField id="bud-name" label="Nama" error={errors.name?.message}>
            {(f) => <Input {...f} autoFocus placeholder="mis. Kebutuhan bulanan" {...register("name")} />}
          </FormField>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="bud-amount" label="Batas total" error={errors.amount?.message}>
              {(f) => <Input {...f} inputMode="decimal" placeholder="mis. 3.000.000" {...register("amount")} />}
            </FormField>
            <FormField id="bud-period" label="Periode">
              {(f) => (
                <NativeSelect {...f} {...register("periodType")}>
                  {PERIODS.map((p) => (
                    <option key={p} value={p}>
                      {BUDGET_PERIOD_LABELS[p]}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="bud-start"
              label="Mulai"
              error={errors.startDate?.message}
              hint={periodType === "MONTHLY" ? "Periode bulanan mengikuti tanggal ini (1–28)." : undefined}
            >
              {(f) => <Input {...f} type="date" {...register("startDate")} />}
            </FormField>
            <FormField
              id="bud-end"
              label={periodType === "CUSTOM" ? "Berakhir" : "Berakhir (opsional)"}
              error={errors.endDate?.message}
            >
              {(f) => <Input {...f} type="date" {...register("endDate")} />}
            </FormField>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="bud-threshold"
              label="Peringatkan di (%)"
              error={errors.alertThresholdPct?.message}
              hint="Kosong = ikut pengaturan profil."
            >
              {(f) => <Input {...f} type="number" inputMode="numeric" min={1} max={100} placeholder="80" {...register("alertThresholdPct")} />}
            </FormField>
            {periodType !== "CUSTOM" ? (
              <label className="flex items-start gap-2 self-end pb-1.5 text-sm">
                <input type="checkbox" className="mt-0.5 size-4 accent-primary" {...register("isRepeating")} />
                <span>
                  Berulang tiap periode
                  <span className="block text-xs text-muted-foreground">Bila dimatikan, hanya berlaku satu periode.</span>
                </span>
              </label>
            ) : null}
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Kategori</legend>
            <p className="text-xs text-muted-foreground">
              Memilih induk sudah mencakup subkategorinya. Batas per kategori boleh dikosongkan.
            </p>
            <div className="max-h-56 space-y-1 overflow-y-auto rounded-lg border p-2">
              {visible.map((p) => (
                <div key={p.id}>
                  <CategoryRow
                    id={p.id}
                    name={p.name}
                    archived={p.archived}
                    checked={p.id in selected}
                    disabled={p.children.some((ch) => ch.id in selected)}
                    limit={selected[p.id]}
                    onToggle={toggle}
                    onLimit={(v) => setSelected((cur) => ({ ...cur, [p.id]: v }))}
                  />
                  {p.children.map((ch) => (
                    <div key={ch.id} className="pl-6">
                      <CategoryRow
                        id={ch.id}
                        name={ch.name}
                        archived={ch.archived}
                        checked={ch.id in selected}
                        disabled={parentOf(ch.id)?.id !== undefined && parentOf(ch.id)!.id in selected}
                        limit={selected[ch.id]}
                        onToggle={toggle}
                        onLimit={(v) => setSelected((cur) => ({ ...cur, [ch.id]: v }))}
                      />
                    </div>
                  ))}
                </div>
              ))}
            </div>
            {categoryError ? <p className="text-sm text-destructive">{categoryError}</p> : null}
            {overAllocated ? (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                Jumlah batas kategori ({formatMoney(limitSum)}) melebihi batas total. Tetap bisa disimpan.
              </p>
            ) : null}
          </fieldset>
        </form>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Batal
          </Button>
          <Button type="submit" form="budget-form" disabled={isSubmitting}>
            {isSubmitting ? "Menyimpan…" : "Simpan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CategoryRow(props: {
  id: string;
  name: string;
  archived: boolean;
  checked: boolean;
  disabled: boolean;
  limit: string | undefined;
  onToggle: (id: string, on: boolean) => void;
  onLimit: (value: string) => void;
}) {
  const { id, name, archived, checked, disabled, limit, onToggle, onLimit } = props;
  return (
    <div className="flex items-center gap-2 py-1">
      <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onToggle(id, e.target.checked)}
        />
        <span className="truncate">
          {name}
          {archived ? " (diarsipkan)" : ""}
        </span>
      </label>
      {checked ? (
        <Input
          aria-label={`Batas untuk ${name}`}
          inputMode="decimal"
          placeholder="Batas (opsional)"
          className="h-7 w-36"
          value={limit ?? ""}
          onChange={(e) => onLimit(e.target.value)}
        />
      ) : null}
    </div>
  );
}
