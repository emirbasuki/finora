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
import { decimalToInput, parseDecimalInput, RATE_MAX_INT_DIGITS } from "@/lib/quantity";
import type { FxRateView } from "@/server/modules/fx/fx.types";

function parseRate(text: string): string | null {
  try {
    const d = parseDecimalInput(text, 10, RATE_MAX_INT_DIGITS);
    return d.gt(0) ? d.toFixed() : null;
  } catch {
    return null;
  }
}

const schema = z
  .object({ currency: z.string(), date: z.string(), rate: z.string() })
  .superRefine((v, ctx) => {
    if (!/^[A-Za-z]{3}$/.test(v.currency.trim())) {
      ctx.addIssue({ code: "custom", path: ["currency"], message: "Kode 3 huruf, mis. USD" });
    }
    if (!isDateOnly(v.date)) ctx.addIssue({ code: "custom", path: ["date"], message: "Tanggal tidak valid" });
    if (!v.rate.trim()) ctx.addIssue({ code: "custom", path: ["rate"], message: "Kurs wajib diisi" });
    else if (parseRate(v.rate) === null) {
      ctx.addIssue({ code: "custom", path: ["rate"], message: "Kurs harus lebih dari 0 (maks. 10 angka di belakang koma)" });
    }
  });
type Values = z.infer<typeof schema>;

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Ada = ubah kurs (mata uang & tanggal terkunci karena itu kunci unik). */
  rate: FxRateView | null;
  baseCurrency: string;
  suggestions: string[];
};

export function FxRateDialog({ open, onOpenChange, rate, baseCurrency, suggestions }: Props) {
  const router = useRouter();
  // Galat dari server (mis. 409/422) juga ditampilkan di form, bukan hanya toast.
  const [serverError, setServerError] = useState<string | null>(null);
  const editing = rate !== null;
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      currency: rate?.currency ?? suggestions[0] ?? "",
      date: rate?.date ?? today(),
      rate: rate ? decimalToInput(rate.rate) : "",
    },
  });

  async function onSubmit(v: Values) {
    setServerError(null);
    try {
      await apiFetch("/api/v1/fx-rates", {
        method: "PUT",
        body: { currency: v.currency.trim().toUpperCase(), date: v.date, rate: parseRate(v.rate)! },
      });
      toast.success("Kurs disimpan.");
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
          <DialogTitle>{editing ? "Ubah kurs" : "Tambah kurs"}</DialogTitle>
          <DialogDescription>
            Isi berapa {baseCurrency} untuk 1 satuan mata uang asing. Tanggal yang sudah punya kurs akan ditimpa.
          </DialogDescription>
        </DialogHeader>
        <form id="fx-rate-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="fx-currency" label="Mata uang" error={errors.currency?.message}>
              {(f) => (
                <>
                  <Input
                    {...f}
                    list="fx-currency-suggestions"
                    maxLength={3}
                    className="uppercase"
                    placeholder="mis. USD"
                    autoComplete="off"
                    disabled={editing}
                    {...register("currency")}
                  />
                  <datalist id="fx-currency-suggestions">
                    {suggestions.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </>
              )}
            </FormField>
            <FormField id="fx-date" label="Tanggal berlaku" error={errors.date?.message}>
              {(f) => <Input {...f} type="date" disabled={editing} {...register("date")} />}
            </FormField>
          </div>
          <FormField id="fx-rate" label={`Kurs (1 satuan = ... ${baseCurrency})`} error={errors.rate?.message}>
            {(f) => <Input {...f} inputMode="decimal" placeholder="mis. 16.000" {...register("rate")} />}
          </FormField>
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
          <Button type="submit" form="fx-rate-form" disabled={isSubmitting}>
            {isSubmitting ? "Menyimpan…" : "Simpan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
