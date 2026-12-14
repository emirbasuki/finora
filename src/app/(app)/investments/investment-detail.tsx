"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeft, Pencil, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { MoneyText } from "@/components/shared/money-text";
import { PageHeader } from "@/components/shared/page-header";
import { apiFetch } from "@/lib/api-client";
import { formatDate } from "@/lib/dates";
import { ASSET_CLASS_LABELS, ASSET_UNIT_LABELS, INVESTMENT_TX_TYPE_LABELS, investmentTxLabelLower } from "@/lib/finance-labels";
import { formatPercent } from "@/lib/money";
import { formatDecimal, formatQuantity } from "@/lib/quantity";
import type { InvestmentDetailView, InvestmentTxView } from "@/server/modules/investments/investments.types";
import { InvestmentFormDialog } from "./investment-form-dialog";
import { InvestmentTxDialog } from "./investment-tx-dialog";
import { formatPrice, quantityText, type InvestmentAccount } from "./investment-types";
import { PriceChart } from "./price-chart";
import { PriceDialog } from "./price-dialog";

type Props = { investment: InvestmentDetailView; accounts: InvestmentAccount[] };

export function InvestmentDetail({ investment: inv, accounts }: Props) {
  const router = useRouter();
  const [txOpen, setTxOpen] = useState(false);
  const [txKey, setTxKey] = useState(0);
  const [editingTx, setEditingTx] = useState<InvestmentTxView | null>(null);
  const [priceOpen, setPriceOpen] = useState(false);
  const [priceKey, setPriceKey] = useState(0);
  const [formOpen, setFormOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);

  function openTx(tx: InvestmentTxView | null) {
    setEditingTx(tx);
    setTxKey((k) => k + 1);
    setTxOpen(true);
  }

  /** Jalankan aksi API; pesan galat ditampilkan sebagai toast (ConfirmDialog tidak menangkap galat). */
  async function run(fn: () => Promise<unknown>, success: string, then?: () => void) {
    try {
      await fn();
      toast.success(success);
      if (then) then();
      else router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal.");
    }
  }

  const cur = inv.currency;
  const description = [
    ASSET_CLASS_LABELS[inv.assetClass],
    inv.accountName,
    `satuan ${ASSET_UNIT_LABELS[inv.unit]}`,
    cur,
  ].join(" · ");
  const chartPoints = [...inv.prices].reverse();

  return (
    <div className="space-y-6">
      <Button variant="ghost" size="sm" nativeButton={false} render={<Link href="/investments" />}>
        <ArrowLeft /> Semua aset
      </Button>
      <PageHeader
        title={`${inv.symbol ? `${inv.symbol} · ` : ""}${inv.name}`}
        description={description}
        actions={
          <div className="flex flex-wrap gap-2 sm:justify-end">
            {!inv.archived && !inv.accountArchived ? (
              <Button onClick={() => openTx(null)}>
                <Plus /> Catat transaksi
              </Button>
            ) : null}
            <Button
              variant="outline"
              onClick={() => {
                setPriceKey((k) => k + 1);
                setPriceOpen(true);
              }}
            >
              Perbarui harga
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setFormKey((k) => k + 1);
                setFormOpen(true);
              }}
            >
              <Pencil /> Ubah aset
            </Button>
            {inv.archived ? (
              <Button
                variant="outline"
                onClick={() => run(() => apiFetch(`/api/v1/investments/${inv.id}/archive`, { method: "DELETE" }), "Aset diaktifkan kembali.")}
              >
                Aktifkan kembali
              </Button>
            ) : (
              <ConfirmDialog
                trigger={<Button variant="outline" disabled={!inv.archivable} title={inv.archivable ? undefined : "Hanya bisa bila jumlah yang dimiliki 0"} />}
                triggerLabel="Arsipkan"
                title={`Arsipkan ${inv.name}?`}
                description="Aset disembunyikan dari daftar portofolio. Riwayat transaksi tetap tersimpan dan bisa diaktifkan kembali."
                confirmLabel="Arsipkan"
                destructive={false}
                onConfirm={() => run(() => apiFetch(`/api/v1/investments/${inv.id}/archive`, { method: "POST" }), "Aset diarsipkan.")}
              />
            )}
            {inv.deletable ? (
              <ConfirmDialog
                trigger={<Button variant="destructive" />}
                triggerLabel={
                  <>
                    <Trash2 /> Hapus
                  </>
                }
                title={`Hapus ${inv.name}?`}
                description="Aset ini belum punya transaksi. Harga yang pernah dicatat ikut terhapus. Tindakan ini tidak bisa dibatalkan."
                confirmLabel="Hapus"
                onConfirm={() =>
                  run(() => apiFetch(`/api/v1/investments/${inv.id}`, { method: "DELETE" }), "Aset dihapus.", () => router.push("/investments"))
                }
              />
            ) : null}
          </div>
        }
      />

      {inv.archived ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          Aset ini diarsipkan: tidak tampil di portofolio dan tidak bisa menerima transaksi baru sampai diaktifkan kembali.
        </p>
      ) : null}
      {inv.accountArchived ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          Akun {inv.accountName} sudah diarsipkan, jadi transaksi baru tidak bisa dicatat.
        </p>
      ) : null}
      {inv.marketValue === null ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          {inv.price === null
            ? "Belum ada harga untuk aset ini. Catat harga lewat \"Perbarui harga\" agar nilai pasar terhitung."
            : "Nilai pasar belum bisa dihitung."}
        </p>
      ) : null}
      {inv.fxRate === null ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          Belum ada kurs {cur} ke mata uang dasar, jadi aset ini belum ikut total portofolio.{" "}
          <Link href="/investments/rates" className="font-medium underline">
            Catat kurs
          </Link>
        </p>
      ) : null}

      <section aria-label="Metrik aset" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Metric title="Jumlah dimiliki">{quantityText(inv)}</Metric>
        <Metric title="Rata-rata beli">{inv.avgCost === null ? "–" : formatPrice(inv.avgCost, cur)}</Metric>
        <Metric
          title="Harga terakhir"
          hint={
            inv.price === null
              ? undefined
              : `${inv.priceDate ? formatDate(inv.priceDate) : ""}${inv.priceSource === "TRADE" ? " · dari transaksi" : ""}`
          }
        >
          {inv.price === null ? "–" : formatPrice(inv.price, cur)}
        </Metric>
        <Metric title="Nilai pasar">
          {inv.marketValue === null ? "–" : <MoneyText value={inv.marketValue} currency={cur} />}
        </Metric>
        <Metric title="Modal (yang dimiliki)">
          <MoneyText value={inv.cost} currency={cur} />
        </Metric>
        <Metric
          title="Belum terealisasi"
          hint={inv.unrealizedPct === null ? undefined : formatPercent(inv.unrealizedPct, 2)}
        >
          {inv.unrealized === null ? "–" : <MoneyText value={inv.unrealized} currency={cur} colorize showPlus />}
        </Metric>
        <Metric title="Terealisasi">
          <MoneyText value={inv.realized} currency={cur} colorize showPlus />
        </Metric>
        <Metric title="Dividen">
          <MoneyText value={inv.dividends} currency={cur} />
        </Metric>
        <Metric
          title="Total return"
          hint={`ROI ${inv.roi === null ? "–" : formatPercent(inv.roi, 2)} dari biaya beli`}
        >
          {inv.totalReturn === null ? "–" : <MoneyText value={inv.totalReturn} currency={cur} colorize showPlus />}
        </Metric>
        <Metric title="Total biaya beli">
          <MoneyText value={inv.invested} currency={cur} />
        </Metric>
      </section>
      {inv.notes ? <p className="text-sm text-muted-foreground">{inv.notes}</p> : null}

      <Card>
        <CardHeader>
          <CardTitle>Riwayat harga</CardTitle>
          <CardDescription>Harga yang kamu catat sendiri, per {ASSET_UNIT_LABELS[inv.unit]}. Disesuaikan split saat dihitung.</CardDescription>
        </CardHeader>
        <CardContent>
          {chartPoints.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Belum ada harga manual.</p>
          ) : (
            <PriceChart points={chartPoints} currency={cur} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Transaksi</CardTitle>
          <CardDescription>
            Terbaru di atas. Mengubah atau menghapus transaksi menghitung ulang seluruh posisi; ditolak bila ada penjualan yang
            melebihi kepemilikan.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {inv.transactions.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">Belum ada transaksi.</p>
          ) : (
            <Table>
              <TableCaption className="sr-only">Riwayat transaksi {inv.name}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Tanggal</TableHead>
                  <TableHead>Jenis</TableHead>
                  <TableHead className="text-right">Jumlah</TableHead>
                  <TableHead className="text-right">Harga</TableHead>
                  <TableHead className="text-right">Biaya</TableHead>
                  <TableHead className="text-right">Pajak</TableHead>
                  <TableHead className="text-right">Kas</TableHead>
                  <TableHead className="text-right">Jumlah sesudah</TableHead>
                  <TableHead className="text-right">Rata-rata sesudah</TableHead>
                  <TableHead className="text-right">Terealisasi</TableHead>
                  <TableHead>
                    <span className="sr-only">Aksi</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {inv.transactions.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell className="whitespace-nowrap">{formatDate(t.date)}</TableCell>
                    <TableCell>
                      <Badge variant={t.type === "SELL" ? "secondary" : t.type === "BUY" ? "default" : "outline"}>
                        {INVESTMENT_TX_TYPE_LABELS[t.type]}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {t.type === "SPLIT"
                        ? `1 : ${formatDecimal(t.splitRatio ?? "0", 8)}`
                        : t.quantity
                          ? formatQuantity(t.quantity, inv.assetClass)
                          : "–"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {t.price !== null ? (
                        formatPrice(t.price, cur)
                      ) : t.type === "DIVIDEND" && t.grossAmount ? (
                        <>
                          <MoneyText value={t.grossAmount} currency={cur} />
                          <p className="text-xs text-muted-foreground">dividen kotor</p>
                        </>
                      ) : (
                        "–"
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {t.type === "SPLIT" ? "–" : <MoneyText value={t.fee} currency={cur} />}
                    </TableCell>
                    <TableCell className="text-right">
                      {t.type === "SPLIT" ? "–" : <MoneyText value={t.tax} currency={cur} />}
                    </TableCell>
                    <TableCell className="text-right">
                      {t.cashAmount !== null ? (
                        <MoneyText value={t.cashAmount} currency={cur} colorize showPlus />
                      ) : t.type === "BUY" && !t.withCashFlow ? (
                        <span className="text-xs text-muted-foreground">tanpa arus kas</span>
                      ) : (
                        "–"
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatQuantity(t.quantityAfter, inv.assetClass)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {t.avgCostAfter === null ? "–" : formatPrice(t.avgCostAfter, cur)}
                    </TableCell>
                    <TableCell className="text-right">
                      {t.realized === null ? "–" : <MoneyText value={t.realized} currency={cur} colorize showPlus />}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Ubah transaksi ${investmentTxLabelLower(t.type)} ${formatDate(t.date)}`}
                        onClick={() => openTx(t)}
                        disabled={inv.archived || inv.accountArchived}
                      >
                        <Pencil />
                      </Button>
                      <ConfirmDialog
                        trigger={
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Hapus transaksi ${investmentTxLabelLower(t.type)} ${formatDate(t.date)}`}
                            disabled={inv.archived || inv.accountArchived}
                          />
                        }
                        triggerLabel={<X />}
                        title="Hapus transaksi ini?"
                        description={
                          t.cashAmount !== null
                            ? "Transaksi kas di akun investasi ikut dihapus dan saldo dihitung ulang. Ditolak bila membuat penjualan melebihi kepemilikan."
                            : "Posisi dihitung ulang. Ditolak bila membuat penjualan melebihi kepemilikan."
                        }
                        confirmLabel="Hapus"
                        onConfirm={() =>
                          run(
                            () => apiFetch(`/api/v1/investments/${inv.id}/transactions/${t.id}`, { method: "DELETE" }),
                            "Transaksi dihapus.",
                          )
                        }
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Harga yang dicatat</CardTitle>
        </CardHeader>
        <CardContent>
          {inv.prices.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">Belum ada harga manual.</p>
          ) : (
            <Table>
              <TableCaption className="sr-only">Harga manual {inv.name}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Tanggal</TableHead>
                  <TableHead className="text-right">Harga ({cur})</TableHead>
                  <TableHead>
                    <span className="sr-only">Aksi</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {inv.prices.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell>{formatDate(p.date)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatPrice(p.price, cur)}</TableCell>
                    <TableCell className="text-right">
                      <ConfirmDialog
                        trigger={<Button variant="ghost" size="icon-xs" aria-label={`Hapus harga ${formatDate(p.date)}`} />}
                        triggerLabel={<X />}
                        title="Hapus harga ini?"
                        description={`Harga tanggal ${formatDate(p.date)} dihapus. Nilai pasar memakai harga sebelumnya atau harga transaksi terakhir.`}
                        confirmLabel="Hapus"
                        onConfirm={() =>
                          run(() => apiFetch(`/api/v1/investments/${inv.id}/prices/${p.id}`, { method: "DELETE" }), "Harga dihapus.")
                        }
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <InvestmentTxDialog key={`tx-${txKey}`} open={txOpen} onOpenChange={setTxOpen} investment={inv} tx={editingTx} />
      <PriceDialog key={`price-${priceKey}`} open={priceOpen} onOpenChange={setPriceOpen} investment={inv} />
      <InvestmentFormDialog key={`form-${formKey}`} open={formOpen} onOpenChange={setFormOpen} item={inv} accounts={accounts} />
    </div>
  );
}

function Metric({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription>{title}</CardDescription>
        <CardTitle className="text-lg tabular-nums">{children}</CardTitle>
        {hint ? <p className="text-xs text-muted-foreground tabular-nums">{hint}</p> : null}
      </CardHeader>
    </Card>
  );
}
