import type { DateOnly } from "@/lib/dates";

/**
 * Bentuk data investasi untuk API dan UI. Aman diimpor di klien (tanpa server-only / Prisma).
 * Format angka (semua string): uang 4 desimal, kuantitas 10, harga & biaya rata-rata 8, kurs 10, rasio 6.
 * Kuantitas selalu dalam satuan dasar (lembar, unit, gram, koin); saham Indonesia ditampilkan dalam lot oleh UI
 * (lihat formatQuantity di @/lib/quantity).
 */

export type AssetClassValue =
  | "ID_STOCK"
  | "US_STOCK"
  | "ETF"
  | "MUTUAL_FUND"
  | "BOND"
  | "SUKUK"
  | "GOLD"
  | "CRYPTO"
  | "DEPOSIT"
  | "OTHER";
export type AssetUnitValue = "SHARE" | "UNIT" | "GRAM" | "COIN" | "NOMINAL";
export type InvestmentTxTypeValue = "BUY" | "SELL" | "DIVIDEND" | "SPLIT";

/** Posisi satu aset pada tanggal asOf, dalam mata uang aset. */
export type PositionView = {
  id: string;
  accountId: string;
  accountName: string;
  accountArchived: boolean;
  assetClass: AssetClassValue;
  symbol: string | null;
  name: string;
  currency: string;
  unit: AssetUnitValue;
  notes: string | null;
  archived: boolean;
  /** Kuantitas dimiliki pada asOf. */
  quantity: string;
  /** Modal dari kuantitas yang masih dimiliki. */
  cost: string;
  /** Modal per satuan; null bila kuantitas 0. */
  avgCost: string | null;
  /** Σ biaya beli (termasuk fee & pajak): penyebut ROI. */
  invested: string;
  realized: string;
  dividends: string;
  /** Harga per satuan (sudah disesuaikan split); null bila belum ada harga sama sekali. */
  price: string | null;
  /** PRICE = harga manual; TRADE = dari transaksi BUY/SELL terakhir (UI memberi label "dari transaksi"). */
  priceSource: "PRICE" | "TRADE" | null;
  priceDate: DateOnly | null;
  /** null bila masih memegang aset tetapi harga tidak diketahui. */
  marketValue: string | null;
  unrealized: string | null;
  /** unrealized / modal; null bila modal 0 atau nilai pasar tidak diketahui. */
  unrealizedPct: string | null;
  /** realized + unrealized + dividen. */
  totalReturn: string | null;
  /** totalReturn / invested; null bila belum ada pembelian. */
  roi: string | null;
  /** 1 mata uang aset = fxRate mata uang dasar pada asOf; null bila kurs belum dicatat. */
  fxRate: string | null;
  /** Nilai pasar dalam mata uang dasar (null bila nilai pasar atau kurs tidak ada). */
  marketValueBase: string | null;
  transactionCount: number;
  /** Hanya aset tanpa transaksi yang boleh dihapus. */
  deletable: boolean;
  /** Boleh diarsipkan: belum diarsipkan dan kuantitas akhir 0. */
  archivable: boolean;
};

export type PortfolioTotals = {
  marketValue: string;
  cost: string;
  invested: string;
  unrealized: string;
  /** unrealized / cost; null bila cost 0. */
  unrealizedPct: string | null;
  realized: string;
  dividends: string;
  totalReturn: string;
  /** totalReturn / invested; null bila invested 0. */
  roi: string | null;
};

export type AllocationItem = {
  assetClass: AssetClassValue;
  /** Nilai pasar dalam mata uang dasar. */
  value: string;
  /** Porsi 0..1 (6 desimal) dari total nilai pasar. */
  share: string;
};

export type PortfolioView = {
  asOf: DateOnly;
  baseCurrency: string;
  positions: PositionView[];
  /**
   * Total dalam mata uang dasar, kurs pada asOf (realized & dividen juga memakai kurs asOf, bukan kurs saat terjadi).
   * Hanya aset yang punya kurs dan harga (atau kuantitas 0) yang ikut dihitung.
   */
  totals: PortfolioTotals;
  allocation: AllocationItem[];
  /** Mata uang tanpa kurs: asetnya tidak ikut total. */
  missingRates: string[];
  /** Id aset yang masih dipegang tetapi belum punya harga: tidak ikut total. */
  unpricedIds: string[];
};

export type InvestmentTxView = {
  id: string;
  type: InvestmentTxTypeValue;
  date: DateOnly;
  quantity: string | null;
  price: string | null;
  /** BUY/SELL: nilai kotor; DIVIDEND: dividen kotor. */
  grossAmount: string | null;
  fee: string;
  tax: string;
  /** SPLIT: rasio, 8 desimal. */
  splitRatio: string | null;
  notes: string | null;
  /** Arus kas bertanda (BUY negatif, SELL/DIVIDEND positif) bila tercatat di ledger; null bila tanpa arus kas. */
  cashAmount: string | null;
  /** BUY tanpa arus kas = false. */
  withCashFlow: boolean;
  transactionId: string | null;
  quantityAfter: string;
  avgCostAfter: string | null;
  /** Hanya SELL. */
  realized: string | null;
  createdAt: Date;
};

export type PriceView = {
  id: string;
  date: DateOnly;
  price: string;
};

/** Detail aset: posisi + riwayat transaksi (terbaru dulu) + harga manual (terbaru dulu). */
export type InvestmentDetailView = PositionView & {
  transactions: InvestmentTxView[];
  prices: PriceView[];
};
