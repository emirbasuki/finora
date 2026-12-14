"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, Coins, Pencil, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";
import { apiFetch } from "@/lib/api-client";
import { formatDate } from "@/lib/dates";
import { formatDecimal } from "@/lib/quantity";
import type { FxRateView } from "@/server/modules/fx/fx.types";
import { useRouter } from "next/navigation";
import { FxRateDialog } from "./fx-rate-dialog";

type Props = { rates: FxRateView[]; baseCurrency: string; suggestions: string[]; missing: string[] };

export function FxRatesView({ rates, baseCurrency, suggestions, missing }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [dialogKey, setDialogKey] = useState(0);
  const [editing, setEditing] = useState<FxRateView | null>(null);

  function openDialog(rate: FxRateView | null) {
    setEditing(rate);
    setDialogKey((k) => k + 1);
    setOpen(true);
  }

  async function remove(id: string) {
    try {
      await apiFetch(`/api/v1/fx-rates/${id}`, { method: "DELETE" });
      toast.success("Kurs dihapus.");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menghapus.");
    }
  }

  const groups = new Map<string, FxRateView[]>();
  for (const r of rates) groups.set(r.currency, [...(groups.get(r.currency) ?? []), r]);

  return (
    <div className="space-y-6">
      <Button variant="ghost" size="sm" nativeButton={false} render={<Link href="/investments" />}>
        <ArrowLeft /> Portofolio
      </Button>
      <PageHeader
        title="Kurs"
        description={`Kurs manual ke mata uang dasar (${baseCurrency}). Dipakai menjumlahkan aset berbeda mata uang. Kurs yang berlaku adalah kurs terakhir pada atau sebelum tanggal posisi.`}
        actions={
          <Button onClick={() => openDialog(null)}>
            <Plus /> Tambah kurs
          </Button>
        }
      />

      {missing.length > 0 ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          Belum ada kurs untuk {missing.join(", ")}. Akun, utang/piutang, atau aset dalam mata uang tersebut belum ikut dijumlahkan di dashboard dan portofolio.
        </p>
      ) : null}

      {rates.length === 0 ? (
        <EmptyState
          icon={Coins}
          title="Belum ada kurs"
          description={`Catat berapa ${baseCurrency} untuk 1 satuan mata uang asing (mis. 1 USD = 16.000 ${baseCurrency}) bila punya aset berbeda mata uang.`}
          action={
            <Button onClick={() => openDialog(null)}>
              <Plus /> Tambah kurs
            </Button>
          }
        />
      ) : (
        [...groups.entries()].map(([currency, items]) => (
          <Card key={currency}>
            <CardHeader>
              <CardTitle>{currency}</CardTitle>
              <CardDescription>
                1 {currency} dalam {baseCurrency}. Terbaru di atas.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableCaption className="sr-only">
                  Kurs {currency} ke {baseCurrency}
                </TableCaption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Tanggal</TableHead>
                    <TableHead className="text-right">Kurs ({baseCurrency})</TableHead>
                    <TableHead>
                      <span className="sr-only">Aksi</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell>{formatDate(r.date)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatDecimal(r.rate, 10)}</TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Ubah kurs ${r.currency} ${formatDate(r.date)}`}
                          onClick={() => openDialog(r)}
                        >
                          <Pencil />
                        </Button>
                        <ConfirmDialog
                          trigger={<Button variant="ghost" size="icon-xs" aria-label={`Hapus kurs ${r.currency} ${formatDate(r.date)}`} />}
                          triggerLabel={<X />}
                          title="Hapus kurs ini?"
                          description="Perhitungan portofolio memakai kurs sebelumnya; bila tidak ada, aset bermata uang ini tidak ikut dijumlahkan."
                          confirmLabel="Hapus"
                          onConfirm={() => remove(r.id)}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        ))
      )}

      <FxRateDialog
        key={dialogKey}
        open={open}
        onOpenChange={setOpen}
        rate={editing}
        baseCurrency={baseCurrency}
        suggestions={suggestions}
      />
    </div>
  );
}
