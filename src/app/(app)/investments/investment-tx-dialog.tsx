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
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { FormField } from "@/components/shared/form-field";
import { NativeSelect } from "@/components/shared/native-select";
import { apiFetch } from "@/lib/api-client";
import { isDateOnly, today } from "@/lib/dates";
import { ASSET_UNIT_LABELS, INVESTMENT_TX_TYPE_LABELS, investmentTxLabelLower } from "@/lib/finance-labels";
import { Decimal, formatMoney, money, parseMoneyInput, type Money } from "@/lib/money";
import { moneyToInput } from "@/lib/money-form";
import {
  decimalToInput,
  formatDecimal,
  formatQuantity,
  LOT_SIZE,
  lotsToShares,
  parseDecimalInput,
  PRICE_MAX_INT_DIGITS,
  QTY_MAX_INT_DIGITS,
  SPLIT_MAX_INT_DIGITS,
} from "@/lib/quantity";
import { INVESTMENT_TX_TYPES } from "@/server/modules/investments/investments.schema";
import type {
  InvestmentTxTypeValue,
  InvestmentTxView,
  PositionView,
} from "@/server/modules/investments/investments.types";
import { formatPrice, quantityText } from "./investment-types";

const schema = z.object({
  type: z.enum(INVESTMENT_TX_TYPES),
  date: z.string(),
  /** Hanya saham Indonesia: "lot" (1 lot = 100 lembar) atau "share" (lembar). */
  qtyMode: z.enum(["lot", "share"]),
  quantity: z.string(),
  price: z.string(),
  fee: z.string(),
  tax: z.string(),
  grossAmount: z.string(),
  ratio: z.string(),
  withCashFlow: z.boolean(),
  notes: z.string().max(500, "Maksimal 500 karakter"),
});
type Values = z.infer<typeof schema>;
type Field = keyof Values;

type Parsed = {
  issues: { path: Field; message: string }[];
  body: Record<string, unknown> | null;
  /** Nilai kotor (qty × harga untuk BUY/SELL, atau dividen kotor), 4 desimal. */
  gross: Money | null;
  /** Arus kas bersih bertanda; null bila belum bisa dihitung atau tanpa arus kas. */
  cash: Money | null;
  /** Kuantitas dalam satuan dasar (lembar/unit). */
  shares: Money | null;
};

function tryParse<T>(fn: () => T): { value: T } | { error: string } {
  try {
    return { value: fn() };
  } catch (err) {
    return { error: err instanceof Error ? err.message.replace(/: ".*"$/, "") : "Angka tidak valid" };
  }
}

/** Fee/pajak: kosong = 0. */
function parseOptionalMoney(text: string): { value: Money } | { error: string } {
  if (!text.trim()) return { value: money(0) };
  const r = tryParse(() => parseMoneyInput(text));
  if ("error" in r) return { error: "Nominal tidak valid" };
  return r.value.isNegative() ? { error: "Tidak boleh negatif" } : { value: r.value };
}

/** Validasi + susun body API + pratinjau. Dipakai resolver dan pratinjau agar selalu konsisten. */
function parseValues(v: Values, assetClass: string): Parsed {
  const issues: Parsed["issues"] = [];
  const out: Parsed = { issues, body: null, gross: null, cash: null, shares: null };
  const add = (path: Field, message: string) => issues.push({ path, message });

  if (!isDateOnly(v.date)) add("date", "Tanggal tidak valid");
  const notes = v.notes.trim() || null;

  if (v.type === "SPLIT") {
    const r = tryParse(() => parseDecimalInput(v.ratio, 8, SPLIT_MAX_INT_DIGITS));
    if ("error" in r) add("ratio", r.error);
    else if (r.value.lte(0)) add("ratio", "Rasio harus lebih dari 0");
    if (issues.length === 0 && "value" in r) out.body = { type: "SPLIT", date: v.date, ratio: r.value.toFixed(), notes };
    return out;
  }

  const fee = parseOptionalMoney(v.fee);
  const tax = parseOptionalMoney(v.tax);
  if ("error" in fee) add("fee", fee.error);
  if ("error" in tax) add("tax", tax.error);

  if (v.type === "DIVIDEND") {
    const g = tryParse(() => parseMoneyInput(v.grossAmount));
    if ("error" in g) add("grossAmount", "Nominal tidak valid");
    else if (g.value.lte(0)) add("grossAmount", "Dividen kotor harus lebih dari 0");
    if ("value" in g && "value" in fee && "value" in tax) {
      out.gross = g.value;
      const net = g.value.minus(tax.value).minus(fee.value);
      out.cash = net;
      if (g.value.gt(0) && net.lte(0)) add("grossAmount", "Dividen bersih (kotor − pajak − biaya) harus lebih dari 0");
      if (issues.length === 0) {
        out.body = {
          type: "DIVIDEND",
          date: v.date,
          grossAmount: g.value.toFixed(),
          tax: tax.value.toFixed(),
          fee: fee.value.toFixed(),
          notes,
        };
      }
    }
    return out;
  }

  // BUY / SELL
  const lot = assetClass === "ID_STOCK" && v.qtyMode === "lot";
  const q = tryParse(() => parseDecimalInput(v.quantity, lot ? 8 : 10, QTY_MAX_INT_DIGITS));
  if ("error" in q) add("quantity", q.error);
  else if (q.value.lte(0)) add("quantity", "Jumlah harus lebih dari 0");
  const p = tryParse(() => parseDecimalInput(v.price, 8, PRICE_MAX_INT_DIGITS));
  if ("error" in p) add("price", p.error);

  if ("value" in q && "value" in p && q.value.gt(0)) {
    const shares = lot ? lotsToShares(q.value) : q.value;
    out.shares = shares;
    const gross = shares.times(p.value).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
    out.gross = gross;
    if ("value" in fee && "value" in tax) {
      const costs = fee.value.plus(tax.value);
      if (v.type === "BUY") {
        out.cash = v.withCashFlow ? gross.plus(costs).negated() : null;
      } else {
        const proceeds = gross.minus(costs);
        out.cash = proceeds;
        if (proceeds.isNegative()) add("fee", "Hasil penjualan bersih tidak boleh negatif");
      }
      if (issues.length === 0) {
        out.body = {
          type: v.type,
          date: v.date,
          quantity: shares.toFixed(),
          price: p.value.toFixed(),
          fee: fee.value.toFixed(),
          tax: tax.value.toFixed(),
          ...(v.type === "BUY" ? { withCashFlow: v.withCashFlow } : {}),
          notes,
        };
      }
    }
  }
  return out;
}

function defaultValues(inv: PositionView, tx: InvestmentTxView | null, type: InvestmentTxTypeValue): Values {
  const base: Values = {
    type,
    date: today(),
    qtyMode: inv.assetClass === "ID_STOCK" ? "lot" : "share",
    quantity: "",
    price: "",
    fee: "",
    tax: "",
    grossAmount: "",
    ratio: "",
    withCashFlow: true,
    notes: "",
  };
  if (!tx) return base;
  const qty = tx.quantity ?? "";
  const asLots = inv.assetClass === "ID_STOCK" && qty !== "" && new Decimal(qty).mod(LOT_SIZE).isZero();
  return {
    ...base,
    type: tx.type,
    date: tx.date,
    qtyMode: asLots ? "lot" : "share",
    quantity: qty ? decimalToInput(asLots ? new Decimal(qty).dividedBy(LOT_SIZE).toFixed() : qty) : "",
    price: decimalToInput(tx.price),
    fee: money(tx.fee).isZero() ? "" : moneyToInput(tx.fee),
    tax: money(tx.tax).isZero() ? "" : moneyToInput(tx.tax),
    grossAmount: tx.type === "DIVIDEND" ? moneyToInput(tx.grossAmount) : "",
    ratio: decimalToInput(tx.splitRatio),
    withCashFlow: tx.withCashFlow,
    notes: tx.notes ?? "",
  };
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  investment: PositionView;
  /** Ada = ubah transaksi (jenis tidak bisa diganti). */
  tx?: InvestmentTxView | null;
  /** Jenis awal saat mencatat baru. */
  initialType?: InvestmentTxTypeValue;
};

export function InvestmentTxDialog({ open, onOpenChange, investment, tx = null, initialType = "BUY" }: Props) {
  const router = useRouter();
  const editing = tx !== null;
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    control,
    setValue,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(
      schema.superRefine((v, ctx) => {
        for (const i of parseValues(v, investment.assetClass).issues) {
          ctx.addIssue({ code: "custom", path: [i.path], message: i.message });
        }
      }),
    ),
    defaultValues: defaultValues(investment, tx, initialType),
  });
  const values = useWatch({ control });
  const type = (values.type ?? "BUY") as InvestmentTxTypeValue;
  const withCashFlow = values.withCashFlow ?? true;
  const idStock = investment.assetClass === "ID_STOCK";
  const lotMode = idStock && values.qtyMode === "lot";
  const unitLabel = lotMode ? "lot" : idStock ? "lembar" : ASSET_UNIT_LABELS[investment.unit];
  const cur = investment.currency;
  const trade = type === "BUY" || type === "SELL";

  const preview = parseValues({ ...defaultValues(investment, null, type), ...values } as Values, investment.assetClass);

  /**
   * Kepemilikan yang tersedia untuk dijual. Saat mengubah SELL: posisi tepat sebelum SELL itu
   * (kuantitas sesudahnya + kuantitas yang dijual), bukan posisi hari ini, agar split atau transaksi
   * sesudahnya tidak ikut terhitung.
   */
  const held =
    tx?.type === "SELL" && tx.quantity ? money(tx.quantityAfter).plus(money(tx.quantity)) : money(investment.quantity);

  function sellAll() {
    if (idStock && values.qtyMode === "lot" && !held.mod(LOT_SIZE).isZero()) {
      setValue("qtyMode", "share");
      setValue("quantity", decimalToInput(held.toFixed()), { shouldValidate: true });
      return;
    }
    const lots = idStock && values.qtyMode === "lot";
    setValue("quantity", decimalToInput(lots ? held.dividedBy(LOT_SIZE).toFixed() : held.toFixed()), { shouldValidate: true });
  }

  function changeQtyMode(next: "lot" | "share") {
    // Ubah angka yang sudah diketik agar tetap berarti jumlah yang sama.
    const current = getValues("quantity");
    setValue("qtyMode", next);
    if (!current.trim()) return;
    const r = tryParse(() => parseDecimalInput(current, 10, QTY_MAX_INT_DIGITS));
    if ("error" in r) return;
    const converted = next === "share" ? r.value.times(LOT_SIZE) : r.value.dividedBy(LOT_SIZE);
    if (next === "lot" && converted.decimalPlaces() > 8) return;
    setValue("quantity", decimalToInput(converted.toFixed()));
  }

  async function onSubmit(v: Values) {
    const parsed = parseValues(v, investment.assetClass);
    if (!parsed.body) return;
    setServerError(null);
    try {
      if (tx) {
        await apiFetch(`/api/v1/investments/${investment.id}/transactions/${tx.id}`, { method: "PATCH", body: parsed.body });
        toast.success("Transaksi diperbarui.");
      } else {
        await apiFetch(`/api/v1/investments/${investment.id}/transactions`, { method: "POST", body: parsed.body });
        toast.success("Transaksi dicatat.");
      }
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      // Pesan 422 (mis. penjualan melebihi kepemilikan) ditampilkan di form agar tidak hilang bersama toast.
      const message = err instanceof Error ? err.message : "Gagal menyimpan.";
      setServerError(message);
      toast.error(message);
    }
  }

  const title = editing ? `Ubah transaksi ${investmentTxLabelLower(type)}` : "Catat transaksi";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {investment.name}
            {investment.symbol ? ` (${investment.symbol})` : ""}. Saat ini dimiliki{" "}
            {quantityText(investment)}. Biaya dan pajak beli/jual bukan pengeluaran; ikut
            dalam modal atau hasil penjualan.
          </DialogDescription>
        </DialogHeader>
        <form id="investment-tx-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="itx-type" label="Jenis">
              {(f) => (
                <NativeSelect {...f} disabled={editing} {...register("type")}>
                  {INVESTMENT_TX_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {INVESTMENT_TX_TYPE_LABELS[t]}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField id="itx-date" label="Tanggal" error={errors.date?.message}>
              {(f) => <Input {...f} type="date" {...register("date")} />}
            </FormField>
          </div>

          {trade ? (
            <>
              {idStock ? (
                <FormField id="itx-mode" label="Satuan jumlah" hint="Saham Indonesia dibeli per lot (1 lot = 100 lembar).">
                  {(f) => (
                    <NativeSelect
                      {...f}
                      value={values.qtyMode ?? "lot"}
                      onChange={(e) => changeQtyMode(e.target.value as "lot" | "share")}
                    >
                      <option value="lot">Lot</option>
                      <option value="share">Lembar</option>
                    </NativeSelect>
                  )}
                </FormField>
              ) : null}
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  id="itx-qty"
                  label={`Jumlah (${unitLabel})`}
                  error={errors.quantity?.message}
                  hint={
                    lotMode && preview.shares ? `= ${formatDecimal(preview.shares)} lembar` : undefined
                  }
                >
                  {(f) => <Input {...f} inputMode="decimal" placeholder="mis. 2" {...register("quantity")} />}
                </FormField>
                <FormField id="itx-price" label={`Harga per ${lotMode ? "lembar" : unitLabel} (${cur})`} error={errors.price?.message}>
                  {(f) => <Input {...f} inputMode="decimal" placeholder="mis. 9.250" {...register("price")} />}
                </FormField>
              </div>
              {type === "SELL" ? (
                <Button type="button" variant="outline" size="sm" onClick={sellAll} disabled={held.lte(0)}>
                  Jual semua ({formatQuantity(held, investment.assetClass)})
                </Button>
              ) : null}
            </>
          ) : null}

          {type === "DIVIDEND" ? (
            <FormField id="itx-gross" label={`Dividen kotor (${cur})`} error={errors.grossAmount?.message}>
              {(f) => <Input {...f} inputMode="decimal" placeholder="mis. 500.000" {...register("grossAmount")} />}
            </FormField>
          ) : null}

          {type === "SPLIT" ? (
            <FormField
              id="itx-ratio"
              label="Rasio split (1 : N)"
              error={errors.ratio?.message}
              hint="Jumlah dikali N, modal tetap. Split 1 : 5 → isi 5. Reverse split 5 : 1 → isi 0,2. Rasio yang tidak habis dibagi (mis. 3 : 1 → 0,33333333) menyisakan pecahan kecil."
            >
              {(f) => <Input {...f} inputMode="decimal" placeholder="mis. 5" {...register("ratio")} />}
            </FormField>
          ) : null}

          {type !== "SPLIT" ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="itx-fee" label={`Biaya (${cur}, opsional)`} error={errors.fee?.message}>
                {(f) => <Input {...f} inputMode="decimal" placeholder="0" {...register("fee")} />}
              </FormField>
              <FormField id="itx-tax" label={`Pajak (${cur}, opsional)`} error={errors.tax?.message}>
                {(f) => <Input {...f} inputMode="decimal" placeholder="0" {...register("tax")} />}
              </FormField>
            </div>
          ) : null}

          {type === "BUY" ? (
            <div className="flex items-start gap-3 rounded-lg border p-3">
              <Switch
                id="itx-nocash"
                checked={!withCashFlow}
                onCheckedChange={(checked) => setValue("withCashFlow", !checked)}
              />
              <div className="space-y-1">
                <Label htmlFor="itx-nocash">Tanpa arus kas</Label>
                <p className="text-xs text-muted-foreground">
                  Aktifkan untuk aset lama atau pindahan: posisi dicatat tanpa mengurangi saldo akun investasi.
                </p>
              </div>
            </div>
          ) : null}

          <FormField id="itx-notes" label="Catatan (opsional)" error={errors.notes?.message}>
            {(f) => <Input {...f} {...register("notes")} />}
          </FormField>

          {trade || type === "DIVIDEND" ? (
            <dl className="space-y-1 rounded-lg bg-muted/50 px-3 py-2 text-sm" aria-label="Pratinjau">
              {trade ? (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">Nilai kotor</dt>
                  <dd className="tabular-nums">{preview.gross ? formatMoney(preview.gross, { currency: cur }) : "–"}</dd>
                </div>
              ) : null}
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">
                  {type === "BUY" ? "Kas keluar" : "Kas masuk (bersih)"}
                </dt>
                <dd className="tabular-nums font-medium">
                  {type === "BUY" && !withCashFlow
                    ? "Tanpa arus kas"
                    : preview.cash
                      ? formatMoney(preview.cash.abs(), { currency: cur })
                      : "–"}
                </dd>
              </div>
              {trade && preview.shares && preview.body && "price" in preview.body ? (
                <p className="text-xs text-muted-foreground">
                  {formatDecimal(preview.shares)} × {formatPrice(String(preview.body.price), cur)}
                </p>
              ) : null}
            </dl>
          ) : null}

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
          <Button type="submit" form="investment-tx-form" disabled={isSubmitting}>
            {isSubmitting ? "Menyimpan…" : "Simpan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
