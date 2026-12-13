"use client";

import { useRouter } from "next/navigation";
import { useSyncExternalStore } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { FormField } from "@/components/shared/form-field";
import { NativeSelect } from "@/components/shared/native-select";
import { ApiClientError, apiFetch } from "@/lib/api-client";
import { isDateOnly, today } from "@/lib/dates";
import { money, parseMoneyInput } from "@/lib/money";
import { moneyToInput } from "@/lib/money-form";
import type { TransactionView } from "@/server/modules/transactions/transactions.service";
import { AttachmentsPanel } from "./attachments-panel";

export type FormAccount = { id: string; name: string; currency: string; archived: boolean };
export type FormCategory = {
  id: string;
  name: string;
  kind: "INCOME" | "EXPENSE";
  archived: boolean;
  children: { id: string; name: string; archived: boolean }[];
};

type TxType = "EXPENSE" | "INCOME" | "TRANSFER" | "ADJUSTMENT";
const TYPES: { value: TxType; label: string }[] = [
  { value: "EXPENSE", label: "Pengeluaran" },
  { value: "INCOME", label: "Pemasukan" },
  { value: "TRANSFER", label: "Transfer" },
  { value: "ADJUSTMENT", label: "Penyesuaian" },
];

const LAST_ACCOUNT_KEY = "finora:last-account";

function subscribeStorage(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

function parseAmount(value: string, opts: { allowNegative: boolean }): string | null {
  try {
    const m = parseMoneyInput(value);
    if (m.isZero() || (!opts.allowNegative && m.isNegative())) return null;
    return m.toFixed();
  } catch {
    return null;
  }
}

const schema = z
  .object({
    type: z.enum(["EXPENSE", "INCOME", "TRANSFER", "ADJUSTMENT"]),
    amount: z.string(),
    accountId: z.string(),
    toAccountId: z.string(),
    categoryId: z.string(),
    fee: z.string(),
    date: z.string(),
    description: z.string().max(255, "Maksimal 255 karakter"),
    notes: z.string().max(2000, "Maksimal 2000 karakter"),
    isRefund: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (!parseAmount(v.amount, { allowNegative: v.type === "ADJUSTMENT" })) {
      issue("amount", v.type === "ADJUSTMENT" ? "Nominal tidak valid (boleh negatif, tidak boleh 0)" : "Nominal harus lebih dari 0");
    }
    if (!v.accountId) issue("accountId", "Pilih akun");
    if (!isDateOnly(v.date)) issue("date", "Tanggal tidak valid");
    if ((v.type === "EXPENSE" || v.type === "INCOME") && !v.categoryId) issue("categoryId", "Pilih kategori");
    if (v.type === "TRANSFER") {
      if (!v.toAccountId) issue("toAccountId", "Pilih akun tujuan");
      else if (v.toAccountId === v.accountId) issue("toAccountId", "Akun tujuan harus berbeda");
      if (v.fee.trim()) {
        try {
          if (parseMoneyInput(v.fee).isNegative()) issue("fee", "Biaya tidak boleh negatif");
        } catch {
          issue("fee", "Biaya tidak valid");
        }
      }
    }
  });
type Values = z.infer<typeof schema>;

function defaults(t: TransactionView | null, fallbackAccount: string): Values {
  const base: Values = {
    type: "EXPENSE",
    amount: "",
    accountId: fallbackAccount,
    toAccountId: "",
    categoryId: "",
    fee: "",
    date: today(),
    description: "",
    notes: "",
    isRefund: false,
  };
  if (!t) return base;
  const common = { ...base, type: t.type as TxType, date: t.date, description: t.description, notes: t.notes ?? "" };
  switch (t.type) {
    case "TRANSFER": {
      const from = t.entries.find((e) => e.amount.startsWith("-"));
      const to = t.entries.find((e) => !e.amount.startsWith("-"));
      return {
        ...common,
        accountId: from?.accountId ?? "",
        toAccountId: to?.accountId ?? "",
        amount: moneyToInput(t.amount),
        fee: t.children[0] ? moneyToInput(t.children[0].amount) : "",
      };
    }
    case "ADJUSTMENT":
      return { ...common, accountId: t.entries[0]?.accountId ?? "", amount: moneyToInput(t.entries[0]?.amount) };
    default:
      return {
        ...common,
        accountId: t.entries[0]?.accountId ?? "",
        categoryId: t.entries[0]?.categoryId ?? "",
        amount: moneyToInput(t.amount),
        isRefund: t.isRefund,
      };
  }
}

function toPayload(v: Values) {
  const amount = parseAmount(v.amount, { allowNegative: v.type === "ADJUSTMENT" })!;
  const common = { date: v.date, description: v.description.trim() || null, notes: v.notes.trim() || null };
  switch (v.type) {
    case "TRANSFER": {
      const fee = v.fee.trim() ? parseMoneyInput(v.fee).toFixed() : undefined;
      return { type: v.type, fromAccountId: v.accountId, toAccountId: v.toAccountId, amount, fee, ...common };
    }
    case "ADJUSTMENT":
      return { type: v.type, accountId: v.accountId, amount, ...common };
    default:
      return { type: v.type, accountId: v.accountId, categoryId: v.categoryId, amount, isRefund: v.isRefund, ...common };
  }
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  transaction: TransactionView | null;
  accounts: FormAccount[];
  categories: FormCategory[];
  onDeleted: (t: TransactionView) => void;
};

export function TransactionFormDialog({ open, onOpenChange, transaction, accounts, categories, onDeleted }: Props) {
  const router = useRouter();
  const editing = transaction !== null;
  const locked = Boolean(transaction?.parentId || transaction?.isReconciliationAdjustment);
  // Akun terakhir dipakai sebagai default agar pencatatan berikutnya lebih cepat.
  const lastAccount = useSyncExternalStore(
    subscribeStorage,
    () => window.localStorage.getItem(LAST_ACCOUNT_KEY) ?? "",
    () => "",
  );

  const {
    register,
    handleSubmit,
    setValue,
    control,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    values: defaults(transaction, accounts.some((a) => a.id === lastAccount && !a.archived) ? lastAccount : ""),
  });
  const type = useWatch({ control, name: "type" });
  const accountId = useWatch({ control, name: "accountId" });

  const selectableAccounts = accounts.filter(
    (a) => !a.archived || transaction?.entries.some((e) => e.accountId === a.id),
  );
  const currency = accounts.find((a) => a.id === accountId)?.currency ?? "IDR";
  // Kategori arsip hanya muncul bila sudah dipakai transaksi yang sedang diubah.
  const usedCategory = transaction?.entries[0]?.categoryId;
  const kindCategories = categories
    .filter((c) => c.kind === (type === "INCOME" ? "INCOME" : "EXPENSE"))
    .map((c) => ({ ...c, children: c.children.filter((ch) => !ch.archived || ch.id === usedCategory) }))
    .filter((c) => !c.archived || c.id === usedCategory || c.children.length > 0);

  async function onSubmit(v: Values) {
    const body = toPayload(v);
    try {
      if (transaction) {
        await apiFetch(`/api/v1/transactions/${transaction.id}`, { method: "PUT", body });
        toast.success("Transaksi diperbarui.");
      } else {
        const res = await apiFetch<{ possibleDuplicates: unknown[] }>("/api/v1/transactions", { method: "POST", body });
        window.localStorage.setItem(LAST_ACCOUNT_KEY, v.accountId);
        if (res.possibleDuplicates.length > 0) {
          toast.warning("Tercatat. Ada transaksi mirip di tanggal berdekatan, cek apakah dobel.");
        } else {
          toast.success("Transaksi dicatat.");
        }
      }
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof ApiClientError || err instanceof Error ? err.message : "Gagal menyimpan transaksi.");
    }
  }

  async function remove() {
    if (!transaction) return;
    try {
      await apiFetch(`/api/v1/transactions/${transaction.id}`, { method: "DELETE" });
      onOpenChange(false);
      onDeleted(transaction);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menghapus transaksi.");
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
          <DialogTitle>{editing ? "Ubah transaksi" : "Catat transaksi"}</DialogTitle>
          <DialogDescription>
            {locked
              ? transaction?.parentId
                ? "Ini biaya dari transaksi transfer. Ubah lewat transaksi induknya."
                : "Ini penyesuaian dari rekonsiliasi. Hapus bila perlu, lalu cek saldo ulang."
              : "Transfer antar akun sendiri tidak dihitung sebagai pemasukan/pengeluaran."}
          </DialogDescription>
        </DialogHeader>

        <Tabs value={type} onValueChange={(v) => !editing && setValue("type", v as TxType)}>
          <TabsList className="w-full">
            {TYPES.map((t) => (
              <TabsTrigger key={t.value} value={t.value} disabled={editing && t.value !== type} className="flex-1">
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <form id="tx-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          <fieldset disabled={locked} className="space-y-4">
            <FormField
              id="tx-amount"
              label={type === "ADJUSTMENT" ? `Nominal (${currency}, + menambah / − mengurangi saldo)` : `Nominal (${currency})`}
              error={errors.amount?.message}
            >
              {(f) => (
                <Input {...f} inputMode="decimal" autoFocus placeholder="mis. 35.000" className="h-10 text-lg" {...register("amount")} />
              )}
            </FormField>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="tx-account" label={type === "TRANSFER" ? "Dari akun" : "Akun"} error={errors.accountId?.message}>
                {(f) => (
                  <NativeSelect {...f} {...register("accountId")}>
                    {accountOptions}
                  </NativeSelect>
                )}
              </FormField>
              {type === "TRANSFER" ? (
                <FormField id="tx-to" label="Ke akun" error={errors.toAccountId?.message}>
                  {(f) => (
                    <NativeSelect {...f} {...register("toAccountId")}>
                      {accountOptions}
                    </NativeSelect>
                  )}
                </FormField>
              ) : type === "EXPENSE" || type === "INCOME" ? (
                <FormField id="tx-category" label="Kategori" error={errors.categoryId?.message}>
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
              ) : null}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="tx-date" label="Tanggal" error={errors.date?.message}>
                {(f) => <Input {...f} type="date" {...register("date")} />}
              </FormField>
              {type === "TRANSFER" ? (
                <FormField id="tx-fee" label="Biaya admin (opsional)" error={errors.fee?.message} hint="Dicatat sebagai pengeluaran.">
                  {(f) => <Input {...f} inputMode="decimal" placeholder="mis. 2.500" {...register("fee")} />}
                </FormField>
              ) : null}
            </div>

            <FormField id="tx-desc" label="Keterangan (opsional)" error={errors.description?.message}>
              {(f) => <Input {...f} placeholder="mis. Makan siang" {...register("description")} />}
            </FormField>
            <FormField id="tx-notes" label="Catatan (opsional)" error={errors.notes?.message}>
              {(f) => <Textarea {...f} rows={2} {...register("notes")} />}
            </FormField>

            {type === "EXPENSE" || type === "INCOME" ? (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5 size-4 accent-primary" {...register("isRefund")} />
                <span>
                  {type === "EXPENSE" ? "Refund / uang kembali" : "Pembatalan pemasukan"}
                  <span className="block text-xs text-muted-foreground">
                    {type === "EXPENSE"
                      ? "Saldo bertambah dan mengurangi total pengeluaran kategori ini."
                      : "Saldo berkurang dan mengurangi total pemasukan kategori ini."}
                  </span>
                </span>
              </label>
            ) : null}
          </fieldset>
        </form>

        {transaction ? <AttachmentsPanel transactionId={transaction.id} /> : null}

        <DialogFooter className="gap-2">
          {editing && !transaction?.parentId ? (
            <Button variant="destructive" className="sm:mr-auto" onClick={remove} disabled={isSubmitting}>
              Hapus
            </Button>
          ) : null}
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            Batal
          </Button>
          {!locked ? (
            <Button type="submit" form="tx-form" disabled={isSubmitting}>
              {isSubmitting ? "Menyimpan…" : "Simpan"}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Untuk tampilan: nominal bertanda dari sudut pandang akun tertentu, atau arah umum transaksi. */
export function signedAmount(t: TransactionView, accountId?: string): string {
  if (accountId) {
    const own = t.entries.filter((e) => e.accountId === accountId);
    if (own.length > 0) return own.reduce((sum, e) => sum.plus(e.amount), money(0)).toFixed(4);
  }
  if (t.type === "TRANSFER") return t.amount;
  return t.entries.reduce((sum, e) => sum.plus(e.amount), money(0)).toFixed(4);
}
