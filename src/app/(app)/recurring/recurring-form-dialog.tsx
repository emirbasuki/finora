"use client";

import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FormField } from "@/components/shared/form-field";
import { NativeSelect } from "@/components/shared/native-select";
import { apiFetch } from "@/lib/api-client";
import { isDateOnly, today, type DateOnly } from "@/lib/dates";
import { RECURRING_FREQUENCY_LABELS } from "@/lib/finance-labels";
import { parseMoneyInput } from "@/lib/money";
import { moneyToInput } from "@/lib/money-form";
import { occurrencesBetween } from "@/server/modules/recurring/recurring.calculations";
import type { RecurringView } from "@/server/modules/recurring/recurring.service";

export type FormAccount = { id: string; name: string; currency: string; archived: boolean };
export type FormCategory = {
  id: string;
  name: string;
  kind: "INCOME" | "EXPENSE";
  archived: boolean;
  children: { id: string; name: string; archived: boolean }[];
};

type Type = "EXPENSE" | "INCOME" | "TRANSFER";
const TYPES: { value: Type; label: string }[] = [
  { value: "EXPENSE", label: "Pengeluaran" },
  { value: "INCOME", label: "Pemasukan" },
  { value: "TRANSFER", label: "Transfer" },
];
const FREQUENCIES = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"] as const;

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
    type: z.enum(["EXPENSE", "INCOME", "TRANSFER"]),
    amount: z.string(),
    accountId: z.string(),
    toAccountId: z.string(),
    categoryId: z.string(),
    description: z.string().trim().min(1, "Deskripsi wajib diisi").max(255, "Maksimal 255 karakter"),
    frequency: z.enum(FREQUENCIES),
    interval: z.string(),
    startDate: z.string(),
    endDate: z.string(),
    backfill: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (!parseAmount(v.amount)) issue("amount", "Nominal harus lebih dari 0");
    if (!v.accountId) issue("accountId", "Pilih akun");
    if (v.type === "TRANSFER") {
      if (!v.toAccountId) issue("toAccountId", "Pilih akun tujuan");
      else if (v.toAccountId === v.accountId) issue("toAccountId", "Akun tujuan harus berbeda");
    } else if (!v.categoryId) {
      issue("categoryId", "Pilih kategori");
    }
    const interval = Number(v.interval);
    if (!Number.isInteger(interval) || interval < 1 || interval > 365) issue("interval", "Isi 1 sampai 365");
    if (!isDateOnly(v.startDate)) issue("startDate", "Tanggal tidak valid");
    if (v.endDate && !isDateOnly(v.endDate)) issue("endDate", "Tanggal tidak valid");
    else if (v.endDate && isDateOnly(v.startDate) && v.endDate < v.startDate) issue("endDate", "Sebelum tanggal mulai");
  });
type Values = z.infer<typeof schema>;

function defaults(item: RecurringView | null): Values {
  if (!item) {
    return {
      type: "EXPENSE",
      amount: "",
      accountId: "",
      toAccountId: "",
      categoryId: "",
      description: "",
      frequency: "MONTHLY",
      interval: "1",
      startDate: today(),
      endDate: "",
      backfill: false,
    };
  }
  return {
    type: item.type,
    amount: moneyToInput(item.amount),
    accountId: item.accountId,
    toAccountId: item.toAccountId ?? "",
    categoryId: item.categoryId ?? "",
    description: item.description,
    frequency: item.frequency,
    interval: String(item.interval),
    startDate: item.startDate,
    endDate: item.endDate ?? "",
    backfill: false,
  };
}

function toPayload(v: Values, editing: boolean) {
  const common = {
    amount: parseAmount(v.amount)!,
    description: v.description.trim(),
    frequency: v.frequency,
    interval: Number(v.interval),
    startDate: v.startDate,
    endDate: v.endDate || null,
    ...(editing ? {} : { backfill: v.backfill }),
  };
  return v.type === "TRANSFER"
    ? { type: v.type, fromAccountId: v.accountId, toAccountId: v.toAccountId, ...common }
    : { type: v.type, accountId: v.accountId, categoryId: v.categoryId, ...common };
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item: RecurringView | null;
  accounts: FormAccount[];
  categories: FormCategory[];
};

export function RecurringFormDialog({ open, onOpenChange, item, accounts, categories }: Props) {
  const router = useRouter();
  const editing = item !== null;
  const {
    register,
    handleSubmit,
    setValue,
    control,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema), values: defaults(item) });
  const [type, accountId, frequency, interval, startDate, endDate] = useWatch({
    control,
    name: ["type", "accountId", "frequency", "interval", "startDate", "endDate"],
  });

  const selectableAccounts = accounts.filter(
    (a) => !a.archived || a.id === item?.accountId || a.id === item?.toAccountId,
  );
  const currency = accounts.find((a) => a.id === accountId)?.currency ?? "IDR";
  const usedCategory = item?.categoryId;
  const kindCategories = categories
    .filter((c) => c.kind === (type === "INCOME" ? "INCOME" : "EXPENSE"))
    .map((c) => ({ ...c, children: c.children.filter((ch) => !ch.archived || ch.id === usedCategory) }))
    .filter((c) => !c.archived || c.id === usedCategory || c.children.length > 0);

  // Pratinjau backfill: berapa transaksi yang akan dibuat dari tanggal mulai yang sudah lewat.
  const now = today();
  const intervalNum = Number(interval);
  const backfillCount =
    !editing && isDateOnly(startDate) && startDate < now && Number.isInteger(intervalNum) && intervalNum >= 1 && intervalNum <= 365
      ? occurrencesBetween(
          { frequency, interval: intervalNum, startDate: startDate as DateOnly, endDate: isDateOnly(endDate) ? endDate : null },
          startDate as DateOnly,
          now,
          401,
        ).length
      : 0;

  async function onSubmit(v: Values) {
    const body = toPayload(v, editing);
    try {
      if (item) {
        await apiFetch(`/api/v1/recurring/${item.id}`, { method: "PATCH", body });
        toast.success("Transaksi berulang diperbarui.");
      } else {
        await apiFetch("/api/v1/recurring", { method: "POST", body });
        toast.success("Transaksi berulang dibuat.");
      }
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan.");
    }
  }

  const accountOptions = (
    <>
      <option value="">Pilih akun…</option>
      {selectableAccounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
          {a.archived ? " (diarsipkan)" : ""}
        </option>
      ))}
    </>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Ubah transaksi berulang" : "Tambah transaksi berulang"}</DialogTitle>
          <DialogDescription>
            Transaksi dibuat otomatis tiap jatuh tempo. Tanggal tetap mengikuti tanggal mulai (31 Jan → 28 Feb → 31 Mar).
          </DialogDescription>
        </DialogHeader>

        <Tabs value={type} onValueChange={(v) => !editing && setValue("type", v as Type)}>
          <TabsList className="w-full">
            {TYPES.map((t) => (
              <TabsTrigger key={t.value} value={t.value} disabled={editing && t.value !== type} className="flex-1">
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <form id="recurring-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          <FormField id="rec-amount" label={`Nominal (${currency})`} error={errors.amount?.message}>
            {(f) => <Input {...f} inputMode="decimal" autoFocus placeholder="mis. 150.000" {...register("amount")} />}
          </FormField>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="rec-account" label={type === "TRANSFER" ? "Dari akun" : "Akun"} error={errors.accountId?.message}>
              {(f) => (
                <NativeSelect {...f} {...register("accountId")}>
                  {accountOptions}
                </NativeSelect>
              )}
            </FormField>
            {type === "TRANSFER" ? (
              <FormField id="rec-to" label="Ke akun" error={errors.toAccountId?.message}>
                {(f) => (
                  <NativeSelect {...f} {...register("toAccountId")}>
                    {accountOptions}
                  </NativeSelect>
                )}
              </FormField>
            ) : (
              <FormField id="rec-category" label="Kategori" error={errors.categoryId?.message}>
                {(f) => (
                  <NativeSelect {...f} {...register("categoryId")}>
                    <option value="">Pilih kategori…</option>
                    {kindCategories.map((c) => (
                      <optgroup key={c.id} label={c.name}>
                        {!c.archived || c.id === usedCategory ? (
                          <option value={c.id}>
                            {c.name}
                            {c.children.length > 0 ? " (umum)" : ""}
                            {c.archived ? " (diarsipkan)" : ""}
                          </option>
                        ) : null}
                        {c.children.map((ch) => (
                          <option key={ch.id} value={ch.id}>
                            {ch.name}
                            {ch.archived ? " (diarsipkan)" : ""}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </NativeSelect>
                )}
              </FormField>
            )}
          </div>

          <FormField id="rec-desc" label="Deskripsi" error={errors.description?.message}>
            {(f) => <Input {...f} placeholder="mis. Iuran BPJS" {...register("description")} />}
          </FormField>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="rec-frequency" label="Frekuensi">
              {(f) => (
                <NativeSelect {...f} {...register("frequency")}>
                  {FREQUENCIES.map((fr) => (
                    <option key={fr} value={fr}>
                      {RECURRING_FREQUENCY_LABELS[fr]!.one}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField
              id="rec-interval"
              label={`Setiap berapa ${RECURRING_FREQUENCY_LABELS[frequency]?.unit ?? ""}`}
              error={errors.interval?.message}
            >
              {(f) => <Input {...f} type="number" inputMode="numeric" min={1} max={365} {...register("interval")} />}
            </FormField>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="rec-start" label="Mulai" error={errors.startDate?.message}>
              {(f) => <Input {...f} type="date" {...register("startDate")} />}
            </FormField>
            <FormField id="rec-end" label="Berakhir (opsional)" error={errors.endDate?.message}>
              {(f) => <Input {...f} type="date" {...register("endDate")} />}
            </FormField>
          </div>

          {backfillCount > 0 ? (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 size-4 accent-primary" {...register("backfill")} />
              <span>
                Catat juga yang sudah lewat
                <span className="block text-xs text-muted-foreground">
                  {backfillCount > 400 ? "Lebih dari 400" : backfillCount} transaksi akan dibuat dari tanggal mulai sampai hari ini. Bila tidak
                  dicentang, mulai dari jadwal berikutnya.
                </span>
              </span>
            </label>
          ) : null}
        </form>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Batal
          </Button>
          <Button type="submit" form="recurring-form" disabled={isSubmitting}>
            {isSubmitting ? "Menyimpan…" : "Simpan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
