"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/shared/form-field";
import { apiFetch } from "@/lib/api-client";
import { isDateOnly, today } from "@/lib/dates";
import { ASSET_UNIT_LABELS } from "@/lib/finance-labels";
import { PRICE_MAX_INT_DIGITS, parseDecimalInput } from "@/lib/quantity";
import type { PositionView } from "@/server/modules/investments/investments.types";

function parsePrice(text: string): string | null {
  try {
    return parseDecimalInput(text, 8, PRICE_MAX_INT_DIGITS).toFixed();
  } catch {
    return null;
  }
}

const schema = z
  .object({ date: z.string(), price: z.string() })
  .superRefine((v, ctx) => {
    if (!isDateOnly(v.date)) ctx.addIssue({ code: "custom", path: ["date"], message: "Tanggal tidak valid" });
    if (!v.price.trim()) ctx.addIssue({ code: "custom", path: ["price"], message: "Harga wajib diisi" });
    else if (parsePrice(v.price) === null) {
      ctx.addIssue({ code: "custom", path: ["price"], message: "Harga tidak valid (maks. 8 angka di belakang koma)" });
    }
  });
type Values = z.infer<typeof schema>;

type Props = { open: boolean; onOpenChange: (open: boolean) => void; investment: PositionView };

/** Harga manual per tanggal; mengisi tanggal yang sama menimpa harga sebelumnya. */
export function PriceDialog({ open, onOpenChange, investment }: Props) {
  const router = useRouter();
  // Galat dari server (mis. 409/422) juga ditampilkan di form, bukan hanya toast.
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { date: today(), price: "" } });

  async function onSubmit(v: Values) {
    setServerError(null);
    try {
      await apiFetch(`/api/v1/investments/${investment.id}/prices`, {
        method: "PUT",
        body: { date: v.date, price: parsePrice(v.price)! },
      });
      toast.success("Harga disimpan.");
      onOpenChange(false);
      router.refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Gagal menyimpan.";
      setServerError(message);
      toast.error(message);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Perbarui harga</DialogTitle>
          <DialogDescription>
            {investment.name}. Harga per {investment.assetClass === "ID_STOCK" ? "lembar" : ASSET_UNIT_LABELS[investment.unit]} dalam{" "}
            {investment.currency}. Tanggal yang sudah punya harga akan ditimpa.
          </DialogDescription>
        </DialogHeader>
        <form id="price-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="price-date" label="Tanggal" error={errors.date?.message}>
              {(f) => <Input {...f} type="date" {...register("date")} />}
            </FormField>
            <FormField id="price-value" label={`Harga (${investment.currency})`} error={errors.price?.message}>
              {(f) => <Input {...f} autoFocus inputMode="decimal" placeholder="mis. 9.250" {...register("price")} />}
            </FormField>
          </div>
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
          <Button type="submit" form="price-form" disabled={isSubmitting}>
            {isSubmitting ? "Menyimpan…" : "Simpan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
