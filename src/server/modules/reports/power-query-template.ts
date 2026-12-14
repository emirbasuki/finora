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

type ColumnType = "text" | "number" | "date";

const COLUMNS: Record<PowerQueryDataset, [string, ColumnType][]> = {
  monthly: [
    ["month", "date"],
    ["income", "number"],
    ["expense", "number"],
    ["net", "number"],
    ["savingRate", "number"],
    ["assets", "number"],
    ["liabilities", "number"],
    ["netWorth", "number"],
  ],
  categories: [
    ["month", "date"],
    ["kind", "text"],
    ["categoryId", "text"],
    ["category", "text"],
    ["amount", "number"],
  ],
  "net-worth": [
    ["date", "date"],
    ["assets", "number"],
    ["liabilities", "number"],
    ["netWorth", "number"],
    ["portfolioValue", "number"],
    ["debtPayable", "number"],
    ["debtReceivable", "number"],
  ],
  transactions: [
    ["entryId", "text"],
    ["transactionId", "text"],
    ["date", "date"],
    ["type", "text"],
    ["source", "text"],
    ["description", "text"],
    ["account", "text"],
    ["accountType", "text"],
    ["category", "text"],
    ["parentCategory", "text"],
    ["currency", "text"],
    ["amount", "number"],
    ["amountBase", "number"],
  ],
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
  const types = columns.map(([n, t]) => `{${mText(n)}, type ${t === "date" ? "nullable date" : t === "number" ? "nullable number" : "nullable text"}}`);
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

  const tail = [
    `    Table = Table.FromRecords(Items, ${names}, MissingField.UseNull),`,
    `    Typed = Table.TransformColumnTypes(Table, {${types.join(", ")}}, "en-US")`,
    `in`,
    `    Typed`,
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
