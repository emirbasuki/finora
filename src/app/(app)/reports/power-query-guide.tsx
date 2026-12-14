"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/shared/native-select";
import { buildPowerQueryM, POWER_QUERY_DATASETS_INFO } from "@/server/modules/reports/power-query-template";
import type { PowerQueryDataset } from "@/server/modules/reports/reports.types";

const DATASETS = Object.keys(POWER_QUERY_DATASETS_INFO) as PowerQueryDataset[];

const subscribe = () => () => {};
const getOrigin = () => window.location.origin;
const getServerOrigin = () => "";

export function PowerQueryGuide() {
  const [dataset, setDataset] = useState<PowerQueryDataset>("monthly");
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  // Origin hanya ada di browser; di server dikosongkan agar tidak beda saat hidrasi.
  const origin = useSyncExternalStore(subscribe, getOrigin, getServerOrigin);
  const info = POWER_QUERY_DATASETS_INFO[dataset];
  const code = origin ? buildPowerQueryM(dataset, origin) : "";

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied("ok");
    } catch {
      setCopied("fail");
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Hubungkan Excel (Power Query)</CardTitle>
        <CardDescription>
          Tarik data Finora langsung ke Excel dan segarkan kapan saja dengan Data &gt; Refresh All. Hanya untuk Excel desktop.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-1.5 sm:max-w-sm">
          <Label htmlFor="pq-dataset">Dataset</Label>
          <NativeSelect
            id="pq-dataset"
            value={dataset}
            onChange={(e) => {
              setDataset(e.target.value as PowerQueryDataset);
              setCopied(null);
            }}
          >
            {DATASETS.map((d) => (
              <option key={d} value={d}>
                {POWER_QUERY_DATASETS_INFO[d].label}
              </option>
            ))}
          </NativeSelect>
          <p className="text-xs text-muted-foreground">
            {info.description} Scope token: <span className="font-medium">{info.scopes.join(" + ")}</span>.
          </p>
        </div>

        <ol className="list-decimal space-y-2 pl-5 text-sm">
          <li>
            Buat token API di{" "}
            <Link href="/settings" className="font-medium underline">
              Pengaturan &gt; Token API
            </Link>{" "}
            dengan scope {info.scopes.join(" dan ")}. Salin token saat ditampilkan (hanya muncul sekali).
          </li>
          <li>
            Di Excel: <span className="font-medium">Data &gt; Get Data &gt; From Other Sources &gt; Blank Query</span>, lalu buka{" "}
            <span className="font-medium">Advanced Editor</span> dan tempel kode M di bawah.
          </li>
          <li>
            Buat parameter: <span className="font-medium">Home &gt; Manage Parameters &gt; New Parameter</span>, nama{" "}
            <code className="rounded bg-muted px-1">FinoraToken</code>, tipe Text, nilai = token dari langkah 1.
          </li>
          <li>
            Klik <span className="font-medium">Close &amp; Load</span>. Jika diminta kredensial, pilih <span className="font-medium">Anonymous</span>{" "}
            (token sudah dikirim lewat header). Untuk tingkat privasi, pilih Organizational atau Private.
          </li>
          <li>
            Untuk memperbarui data, pilih <span className="font-medium">Data &gt; Refresh All</span>.
          </li>
          <li>
            Kolom sudah berjudul bahasa Indonesia dan bertipe: jumlah uang tampil dengan pemisah ribuan (simbol mata uang mengikuti pengaturan
            regional Windows), saving rate sebagai persen, dan bulan/tanggal sebagai tanggal. Format yang Anda ubah sendiri di tabel tetap
            dipertahankan saat refresh.
          </li>
          <li>
            Perhatian: token <span className="font-medium">tersimpan di dalam file workbook</span>. Jangan bagikan file tersebut, dan cabut token di
            Pengaturan bila file bocor. Excel Online tidak dapat me-refresh query dengan header khusus.
          </li>
        </ol>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">Kode M untuk dataset {info.label}</p>
            <Button type="button" variant="outline" size="sm" onClick={copy} disabled={!code}>
              <Copy /> Salin kode
            </Button>
          </div>
          <pre
            tabIndex={0}
            aria-label={`Kode Power Query M dataset ${info.label}`}
            className="max-h-96 overflow-auto rounded-lg border bg-muted/40 p-3 text-xs leading-relaxed"
          >
            <code>{code || "Memuat..."}</code>
          </pre>
          <p role="status" className="text-xs text-muted-foreground">
            {copied === "ok" ? "Kode disalin ke papan klip." : copied === "fail" ? "Gagal menyalin. Blok dan salin kode secara manual." : ""}
          </p>
          <p className="text-xs text-muted-foreground">
            Kode ini tidak memuat token. Alamat server diambil dari alamat halaman ini ({origin || "…"}).
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
