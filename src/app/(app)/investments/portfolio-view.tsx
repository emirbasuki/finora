"use client";

import Link from "next/link";
import { useState } from "react";
import { Plus, TrendingUp, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/shared/empty-state";
import { MoneyText } from "@/components/shared/money-text";
import { PageHeader } from "@/components/shared/page-header";
import { ShareBars } from "@/components/shared/share-bars";
import { formatDate } from "@/lib/dates";
import { ASSET_CLASS_LABELS } from "@/lib/finance-labels";
import { formatPercent, money } from "@/lib/money";
import type { PortfolioView as Portfolio, PositionView } from "@/server/modules/investments/investments.types";
import { InvestmentFormDialog } from "./investment-form-dialog";
import { formatPrice, quantityText, type InvestmentAccount } from "./investment-types";

type Props = { portfolio: Portfolio; accounts: InvestmentAccount[]; includeArchived: boolean };

export function PortfolioView({ portfolio, accounts, includeArchived }: Props) {
  const [formOpen, setFormOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const { baseCurrency: base, totals, positions } = portfolio;
  const activeAccounts = accounts.filter((a) => !a.archived);

  function openForm() {
    setFormKey((k) => k + 1);
    setFormOpen(true);
  }

  const unpriced = positions.filter((p) => portfolio.unpricedIds.includes(p.id));
  const totalMarket = money(totals.marketValue);
  const byAsset = positions
    .filter((p) => p.marketValueBase !== null && money(p.marketValueBase).gt(0) && totalMarket.gt(0))
    .map((p) => ({
      key: p.id,
      name: p.symbol ? `${p.symbol} · ${p.name}` : p.name,
      amount: p.marketValueBase!,
      share: money(p.marketValueBase!).dividedBy(totalMarket).toNumber(),
      href: `/investments/${p.id}`,
    }))
    .sort((a, b) => b.share - a.share);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Portofolio"
        description="Saham, reksa dana, emas, kripto, dan aset lain. Nilai pasar memakai harga yang kamu catat; belum ada harga otomatis."
        actions={
          <>
            <Button variant="outline" nativeButton={false} render={<Link href="/investments/rates" />}>
              Kurs
            </Button>
            <Button onClick={openForm} disabled={activeAccounts.length === 0}>
              <Plus /> Tambah aset
            </Button>
          </>
        }
      />

      {portfolio.missingRates.length > 0 ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          Belum ada kurs {portfolio.missingRates.join(", ")} ke {base}. Aset dalam mata uang tersebut belum ikut dijumlahkan.{" "}
          <Link href="/investments/rates" className="font-medium underline">
            Catat kurs
          </Link>
        </p>
      ) : null}
      {unpriced.length > 0 ? (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          Belum ada harga untuk{" "}
          {unpriced.map((p, i) => (
            <span key={p.id}>
              {i > 0 ? ", " : ""}
              <Link href={`/investments/${p.id}`} className="font-medium underline">
                {p.symbol ?? p.name}
              </Link>
            </span>
          ))}
          . Aset ini belum ikut dijumlahkan; perbarui harga dari halaman detailnya.
        </p>
      ) : null}

      {positions.length === 0 ? (
        activeAccounts.length === 0 ? (
          <EmptyState
            icon={Wallet}
            title="Belum ada akun investasi"
            description="Aset disimpan di akun bertipe Investasi (broker/RDN). Buat akunnya dulu, lalu tambahkan aset."
            action={
              <Button nativeButton={false} render={<Link href="/accounts" />}>
                Buka halaman Akun
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={TrendingUp}
            title={includeArchived ? "Belum ada aset" : "Belum ada aset aktif"}
            description="Tambahkan saham, reksa dana, emas, atau kripto yang kamu miliki, lalu catat pembelian dan harganya."
            action={
              <Button onClick={openForm}>
                <Plus /> Tambah aset
              </Button>
            }
          />
        )
      ) : (
        <>
          <section aria-label="Ringkasan portofolio" className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <SummaryCard title="Nilai pasar">
              <MoneyText value={totals.marketValue} currency={base} />
            </SummaryCard>
            <SummaryCard title="Modal (aset yang dimiliki)">
              <MoneyText value={totals.cost} currency={base} />
            </SummaryCard>
            <SummaryCard
              title="Untung/rugi belum terealisasi"
              hint={totals.unrealizedPct === null ? "Belum ada modal" : formatPercent(totals.unrealizedPct, 2)}
            >
              <MoneyText value={totals.unrealized} currency={base} colorize showPlus />
            </SummaryCard>
            <SummaryCard title="Untung/rugi terealisasi">
              <MoneyText value={totals.realized} currency={base} colorize showPlus />
            </SummaryCard>
            <SummaryCard title="Dividen diterima">
              <MoneyText value={totals.dividends} currency={base} />
            </SummaryCard>
            <SummaryCard
              title="Total return"
              hint={`ROI ${totals.roi === null ? "–" : formatPercent(totals.roi, 2)} dari total biaya beli`}
            >
              <MoneyText value={totals.totalReturn} currency={base} colorize showPlus />
            </SummaryCard>
          </section>
          <p className="text-xs text-muted-foreground">
            Ringkasan dalam {base}, kurs per {formatDate(portfolio.asOf)} (termasuk untung/rugi terealisasi dan dividen, juga dari aset yang sudah diarsipkan).
          </p>

          {portfolio.allocation.length > 0 ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>Alokasi per kelas aset</CardTitle>
                  <CardDescription>Porsi nilai pasar dalam {base}.</CardDescription>
                </CardHeader>
                <CardContent>
                  <ShareBars
                    currency={base}
                    label="Alokasi per kelas aset"
                    items={portfolio.allocation.map((a) => ({
                      key: a.assetClass,
                      name: ASSET_CLASS_LABELS[a.assetClass] ?? a.assetClass,
                      amount: a.value,
                      share: Number(a.share),
                    }))}
                  />
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Alokasi per aset</CardTitle>
                  <CardDescription>Porsi nilai pasar dalam {base}.</CardDescription>
                </CardHeader>
                <CardContent>
                  <ShareBars currency={base} label="Alokasi per aset" items={byAsset} />
                </CardContent>
              </Card>
            </div>
          ) : null}
        </>
      )}

      {positions.length > 0 || includeArchived ? (
        <Card>
          <CardHeader>
            <CardTitle>Posisi</CardTitle>
            <CardDescription>Angka tiap aset dalam mata uang asetnya. Geser tabel ke samping bila layar sempit.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {positions.length > 0 ? <PositionsTable positions={positions} /> : null}
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={<Link href={includeArchived ? "/investments" : "/investments?archived=1"} />}
            >
              {includeArchived ? "Sembunyikan aset diarsipkan" : "Tampilkan aset diarsipkan"}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <Button variant="outline" size="sm" nativeButton={false} render={<Link href="/investments?archived=1" />}>
          Tampilkan aset diarsipkan
        </Button>
      )}

      <InvestmentFormDialog key={formKey} open={formOpen} onOpenChange={setFormOpen} item={null} accounts={accounts} />
    </div>
  );
}

function SummaryCard({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription>{title}</CardDescription>
        <CardTitle className="text-xl">{children}</CardTitle>
        {hint ? <p className="text-xs text-muted-foreground tabular-nums">{hint}</p> : null}
      </CardHeader>
    </Card>
  );
}

function PositionsTable({ positions }: { positions: PositionView[] }) {
  return (
    <Table>
      <TableCaption className="sr-only">Posisi investasi per aset</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Aset</TableHead>
          <TableHead className="text-right">Jumlah</TableHead>
          <TableHead className="text-right">Rata-rata beli</TableHead>
          <TableHead className="text-right">Harga terakhir</TableHead>
          <TableHead className="text-right">Nilai pasar</TableHead>
          <TableHead className="text-right">Belum terealisasi</TableHead>
          <TableHead className="text-right">Terealisasi</TableHead>
          <TableHead className="text-right">Dividen</TableHead>
          <TableHead className="text-right">Total return</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {positions.map((p) => (
          <TableRow key={p.id} className={p.archived ? "opacity-70" : undefined}>
            <TableCell className="min-w-44">
              <Link href={`/investments/${p.id}`} className="font-medium hover:underline">
                {p.symbol ? `${p.symbol} · ` : ""}
                {p.name}
              </Link>
              <p className="text-xs text-muted-foreground">
                {ASSET_CLASS_LABELS[p.assetClass]} · {p.accountName}
              </p>
              <div className="mt-1 flex flex-wrap gap-1">
                {p.archived ? <Badge variant="outline">Diarsipkan</Badge> : null}
                {p.fxRate === null ? <Badge variant="outline">Belum ada kurs {p.currency}</Badge> : null}
                {p.marketValue === null ? <Badge variant="outline">Belum ada harga</Badge> : null}
              </div>
            </TableCell>
            <TableCell className="text-right tabular-nums">{quantityText(p)}</TableCell>
            <TableCell className="text-right tabular-nums">
              {p.avgCost === null ? "–" : formatPrice(p.avgCost, p.currency)}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {p.price === null ? (
                "–"
              ) : (
                <>
                  {formatPrice(p.price, p.currency)}
                  <p className="text-xs text-muted-foreground">
                    {p.priceDate ? formatDate(p.priceDate) : ""}
                    {p.priceSource === "TRADE" ? " · dari transaksi" : ""}
                  </p>
                </>
              )}
            </TableCell>
            <TableCell className="text-right">
              {p.marketValue === null ? "–" : <MoneyText value={p.marketValue} currency={p.currency} />}
            </TableCell>
            <TableCell className="text-right">
              {p.unrealized === null ? (
                "–"
              ) : (
                <>
                  <MoneyText value={p.unrealized} currency={p.currency} colorize showPlus />
                  {p.unrealizedPct !== null ? (
                    <p className="text-xs text-muted-foreground tabular-nums">{formatPercent(p.unrealizedPct, 2)}</p>
                  ) : null}
                </>
              )}
            </TableCell>
            <TableCell className="text-right">
              <MoneyText value={p.realized} currency={p.currency} colorize showPlus />
            </TableCell>
            <TableCell className="text-right">
              <MoneyText value={p.dividends} currency={p.currency} />
            </TableCell>
            <TableCell className="text-right">
              {p.totalReturn === null ? (
                "–"
              ) : (
                <>
                  <MoneyText value={p.totalReturn} currency={p.currency} colorize showPlus />
                  <p className="text-xs text-muted-foreground tabular-nums">
                    ROI {p.roi === null ? "–" : formatPercent(p.roi, 2)}
                  </p>
                </>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
