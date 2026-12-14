"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isYearMonth, monthsBetween } from "@/lib/dates";

const MAX_EXCEL_MONTHS = 36;

type Props = { thisMonth: string; defaultFrom: string };

/** Tautan unduh biasa (<a download>): sesi login dikirim lewat cookie, tidak perlu token. */
export function ExportForm({ thisMonth, defaultFrom }: Props) {
  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(thisMonth);
  const [pdfMonth, setPdfMonth] = useState(thisMonth);

  let excelError: string | null = null;
  if (!isYearMonth(from) || !isYearMonth(to)) excelError = "Isi bulan awal dan bulan akhir.";
  else if (from > to) excelError = "Bulan awal tidak boleh setelah bulan akhir.";
  else if (to > thisMonth) excelError = "Bulan akhir tidak boleh melebihi bulan ini.";
  else if (monthsBetween(from, to).length > MAX_EXCEL_MONTHS) excelError = `Rentang maksimal ${MAX_EXCEL_MONTHS} bulan.`;
  const pdfError = !isYearMonth(pdfMonth) ? "Isi bulan laporan." : pdfMonth > thisMonth ? "Bulan tidak boleh melebihi bulan ini." : null;

  const excelHref = `/api/v1/reports/excel?${new URLSearchParams({ from, to }).toString()}`;
  const pdfHref = `/api/v1/reports/pdf?${new URLSearchParams({ month: pdfMonth }).toString()}`;

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Excel (rentang bulan)</CardTitle>
          <CardDescription>
            Sheet Ringkasan, Bulanan, Kategori, Net worth, dan Transaksi. Angka berupa angka asli, bisa dijumlahkan dan difilter. Maksimal{" "}
            {MAX_EXCEL_MONTHS} bulan.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="excel-from">Dari bulan</Label>
              <Input id="excel-from" type="month" value={from} max={thisMonth} onChange={(e) => setFrom(e.target.value)} aria-invalid={Boolean(excelError)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="excel-to">Sampai bulan</Label>
              <Input id="excel-to" type="month" value={to} max={thisMonth} onChange={(e) => setTo(e.target.value)} aria-invalid={Boolean(excelError)} />
            </div>
          </div>
          {excelError ? (
            <p role="alert" className="text-sm text-destructive">
              {excelError}
            </p>
          ) : null}
          <DownloadButton href={excelHref} disabled={Boolean(excelError)} label="Unduh Excel" />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>PDF (satu bulan)</CardTitle>
          <CardDescription>Ringkasan kekayaan, arus kas, metrik beserta rumusnya, kategori, net worth 12 bulan, dan insight.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="pdf-month">Bulan</Label>
            <Input id="pdf-month" type="month" value={pdfMonth} max={thisMonth} onChange={(e) => setPdfMonth(e.target.value)} aria-invalid={Boolean(pdfError)} className="sm:max-w-56" />
          </div>
          {pdfError ? (
            <p role="alert" className="text-sm text-destructive">
              {pdfError}
            </p>
          ) : null}
          <DownloadButton href={pdfHref} disabled={Boolean(pdfError)} label="Unduh PDF" />
        </CardContent>
      </Card>
    </div>
  );
}

function DownloadButton({ href, disabled, label }: { href: string; disabled: boolean; label: string }) {
  if (disabled) {
    return (
      <Button disabled>
        <Download /> {label}
      </Button>
    );
  }
  return (
    <Button nativeButton={false} render={<a href={href} download />}>
      <Download /> {label}
    </Button>
  );
}
