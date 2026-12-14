/**
 * Template Power Query (bahasa M) siap tempel di Excel. Aman dipakai di klien (tanpa impor server).
 * Token TIDAK pernah ditulis di template atau query string: dibaca dari parameter `FinoraToken`
 * dan dikirim lewat header Authorization.
 */
import type { PowerQueryDataset } from "./reports.types";

export const POWER_QUERY_DATASETS_INFO: Record<PowerQueryDataset, { label: string; path: string; scopes: string[]; description: string }> = {
  monthly: {
    label: "Bulanan",
    path: "api/v1/reports/monthly",
    scopes: ["reports:read"],
    description: "Pemasukan, pengeluaran, arus kas bersih, saving rate, dan kekayaan per bulan.",
  },
  categories: {
    label: "Kategori per bulan",
    path: "api/v1/reports/categories",
    scopes: ["reports:read"],
    description: "Total per kategori induk per bulan (pemasukan dan pengeluaran).",
  },
  "net-worth": {
    label: "Net worth",
    path: "api/v1/reports/net-worth",
    scopes: ["reports:read"],
    description: "Riwayat aset, liabilitas, dan net worth akhir tiap bulan.",
  },
  transactions: {
    label: "Transaksi",
    path: "api/v1/reports/transactions",
    scopes: ["reports:read", "transactions:read"],
    description: "Satu baris per entry transaksi (butuh juga scope transactions:read).",
  },
};

/**
 * Tipe kolom M. Excel memakai tipe ini untuk format sel saat memuat tabel:
 * - money   → Currency.Type (angka desimal tetap): pemisah ribuan + simbol mata uang pengaturan regional Windows.
 * - percent → Percentage.Type: tampil sebagai persen (0,28 → 28%).
 * - number  → angka biasa (mis. jumlah dalam mata uang asli akun, yang mata uangnya bisa berbeda-beda).
 * - date / text.
 */
type ColumnType = "text" | "date" | "money" | "percent" | "number";

/** [nama field API, tipe, judul kolom di Excel]. Urutan = urutan kolom di tabel (kolom ID teknis di akhir). */
type Column = [field: string, type: ColumnType, label: string];

const COLUMNS: Record<PowerQueryDataset, Column[]> = {
  monthly: [
    ["month", "date", "Bulan"],
    ["income", "money", "Pemasukan"],
    ["expense", "money", "Pengeluaran"],
    ["net", "money", "Arus kas bersih"],
    ["savingRate", "percent", "Saving rate"],
    ["assets", "money", "Aset"],
    ["liabilities", "money", "Liabilitas"],
    ["netWorth", "money", "Net worth"],
  ],
  categories: [
    ["month", "date", "Bulan"],
    ["kind", "text", "Jenis"],
    ["category", "text", "Kategori"],
    ["amount", "money", "Jumlah"],
    ["categoryId", "text", "ID kategori"],
  ],
  "net-worth": [
    ["date", "date", "Tanggal"],
    ["assets", "money", "Aset"],
    ["liabilities", "money", "Liabilitas"],
    ["netWorth", "money", "Net worth"],
    ["portfolioValue", "money", "Portofolio"],
    ["debtPayable", "money", "Utang"],
    ["debtReceivable", "money", "Piutang"],
  ],
  transactions: [
    ["date", "date", "Tanggal"],
    ["type", "text", "Tipe"],
    ["description", "text", "Deskripsi"],
    ["account", "text", "Akun"],
    ["accountType", "text", "Jenis akun"],
    ["category", "text", "Kategori"],
    ["parentCategory", "text", "Induk kategori"],
    ["currency", "text", "Mata uang"],
    ["amount", "number", "Jumlah"],
    ["amountBase", "money", "Jumlah (mata uang dasar)"],
    ["source", "text", "Sumber"],
    ["transactionId", "text", "ID transaksi"],
    ["entryId", "text", "ID entry"],
  ],
};

const M_TYPES: Record<ColumnType, string> = {
  text: "type nullable text",
  date: "type nullable date",
  number: "type nullable number",
  money: "Currency.Type",
  percent: "Percentage.Type",
};

/** Nilai teknis yang diterjemahkan agar mudah dibaca (sama dengan sheet Excel export). */
const VALUE_LABELS: Partial<Record<PowerQueryDataset, { field: string; map: [string, string][] }>> = {
  categories: { field: "kind", map: [["INCOME", "Pemasukan"], ["EXPENSE", "Pengeluaran"]] },
};

export type PowerQueryOptions = {
  /** monthly/categories: YYYY-MM. transactions: YYYY-MM-DD. */
  from?: string;
  to?: string;
  /** net-worth: 1y | 3y | 5y | 10y. */
  range?: string;
  /** transactions: 1..5000 (default 1000). */
  limit?: number;
};

/** Literal teks M: tanda kutip ganda digandakan. */
function mText(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/** Hanya origin (skema + host + port) yang dipakai; path/query/kredensial dibuang. */
function originOf(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new TypeError("baseUrl harus http(s).");
  return url.origin;
}

function queryRecord(dataset: PowerQueryDataset, o: PowerQueryOptions): [string, string][] {
  const q: [string, string][] = [];
  if (dataset === "net-worth") {
    if (o.range) q.push(["range", o.range]);
    return q;
  }
  if (o.from) q.push(["from", o.from]);
  if (o.to) q.push(["to", o.to]);
  if (dataset === "transactions") q.push(["limit", String(o.limit ?? 1000)]);
  return q;
}

function recordLiteral(entries: [string, string][]): string {
  return `[${entries.map(([k, v]) => `${k} = ${mText(v)}`).join(", ")}]`;
}

/** Membuat query M untuk satu dataset. `baseUrl` = origin aplikasi, mis. "https://finora.example.com". */
export function buildPowerQueryM(dataset: PowerQueryDataset, baseUrl: string, options: PowerQueryOptions = {}): string {
  const info = POWER_QUERY_DATASETS_INFO[dataset];
  const columns = COLUMNS[dataset];
  const names = `{${columns.map(([n]) => mText(n)).join(", ")}}`;
  const types = columns.map(([n, t]) => `{${mText(n)}, ${M_TYPES[t]}}`);
  const renames = columns.map(([n, , label]) => `{${mText(n)}, ${mText(label)}}`);
  const labels = VALUE_LABELS[dataset];
  const params = queryRecord(dataset, options);

  const header = [
    `// Finora - dataset ${info.label}: ${info.description}`,
    `// Buat parameter teks bernama FinoraToken (Home > Manage Parameters) berisi token API Anda.`,
    `// Token wajib punya scope: ${info.scopes.join(", ")}. Token dikirim lewat header Authorization, bukan URL.`,
  ];

  // `indent` = indentasi baris yang memuat pemanggilan (isi record menjorok 4 spasi lagi).
  const request = (queryExpr: string | null, indent: string) =>
    [
      `Json.Document(Web.Contents(BaseUrl, [`,
      `${indent}    RelativePath = ${mText(info.path)},`,
      ...(queryExpr ? [`${indent}    Query = ${queryExpr},`] : []),
      `${indent}    Headers = [Authorization = "Bearer " & FinoraToken]`,
      `${indent}]))`,
    ].join("\n");

  const labelExpr = labels
    ? labels.map.reduceRight((acc, [from, to]) => `if _ = ${mText(from)} then ${mText(to)} else ${acc}`, "_")
    : null;
  const tail = [
    `    Table = Table.FromRecords(Items, ${names}, MissingField.UseNull),`,
    `    Typed = Table.TransformColumnTypes(Table, {${types.join(", ")}}, "en-US"),`,
    ...(labels && labelExpr
      ? [`    Labeled = Table.TransformColumns(Typed, {{${mText(labels.field)}, each ${labelExpr}, type nullable text}}),`]
      : []),
    `    Renamed = Table.RenameColumns(${labels ? "Labeled" : "Typed"}, {${renames.join(", ")}})`,
    `in`,
    `    Renamed`,
  ];

  if (dataset !== "transactions") {
    return [
      ...header,
      `let`,
      `    BaseUrl = ${mText(originOf(baseUrl))},`,
      `    Source = ${request(params.length > 0 ? recordLiteral(params) : null, "    ")},`,
      `    Items = Source[data][items],`,
      ...tail,
    ].join("\n");
  }

  // Transaksi: ikuti nextCursor sampai habis.
  return [
    ...header,
    `let`,
    `    BaseUrl = ${mText(originOf(baseUrl))},`,
    `    FetchPage = (pageCursor as nullable text) as record =>`,
    `        let`,
    `            Query = ${recordLiteral(params)} & (if pageCursor = null then [] else [cursor = pageCursor]),`,
    `            Response = ${request("Query", "            ")}`,
    `        in`,
    `            Response[data],`,
    `    Pages = List.Generate(`,
    `        () => [Page = FetchPage(null)],`,
    `        each [Page] <> null,`,
    `        each [Page = if [Page][nextCursor] = null then null else FetchPage([Page][nextCursor])],`,
    `        each [Page][items]`,
    `    ),`,
    `    Items = List.Combine(Pages),`,
    ...tail,
  ].join("\n");
}
