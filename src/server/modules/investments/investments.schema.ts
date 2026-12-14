import { z } from "zod";
import { Decimal } from "@/lib/money";
import {
  zDateOnly,
  zNonNegativeMoney,
  zOptionalText,
  zPositiveMoney,
  zPrice,
  zQuantity,
  zQueryBool,
  zSplitRatio,
  zUuid,
} from "@/server/lib/schemas";

export const ASSET_CLASSES = ["ID_STOCK", "US_STOCK", "ETF", "MUTUAL_FUND", "BOND", "SUKUK", "GOLD", "CRYPTO", "DEPOSIT", "OTHER"] as const;
export const ASSET_UNITS = ["SHARE", "UNIT", "GRAM", "COIN", "NOMINAL"] as const;
/** Tipe transaksi yang didukung Tahap 8. INTEREST dan FEE ada di enum database tetapi ditunda. */
export const INVESTMENT_TX_TYPES = ["BUY", "SELL", "DIVIDEND", "SPLIT"] as const;

const name = z.string().trim().min(1, "Nama aset wajib diisi").max(150, "Maksimal 150 karakter");
/** Simbol/ticker: huruf besar, string kosong dianggap tidak ada. */
const symbol = z
  .string()
  .trim()
  .toUpperCase()
  .max(30, "Maksimal 30 karakter")
  .nullish()
  .transform((v) => (v ? v : null));

export const createInvestmentSchema = z.object({
  /** Akun bertipe INVESTMENT (broker/RDN/exchange); mata uang aset mengikuti akun. */
  accountId: zUuid,
  assetClass: z.enum(ASSET_CLASSES),
  symbol,
  name,
  /** Kosong = satuan bawaan kelas aset (saham/ETF lembar, reksa dana unit, emas gram, kripto koin, obligasi/sukuk/deposito nominal). */
  unit: z.enum(ASSET_UNITS).nullish().transform((v) => v ?? null),
  notes: zOptionalText(2000),
});
export type CreateInvestmentInput = z.infer<typeof createInvestmentSchema>;

/** PATCH parsial. accountId dan unit hanya bisa diubah selagi belum ada transaksi. */
export const updateInvestmentSchema = z
  .object({
    name: name.optional(),
    symbol: symbol.optional(),
    assetClass: z.enum(ASSET_CLASSES).optional(),
    notes: zOptionalText(2000).optional(),
    accountId: zUuid.optional(),
    unit: z.enum(ASSET_UNITS).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Tidak ada yang diubah");
export type UpdateInvestmentInput = z.infer<typeof updateInvestmentSchema>;

const fee = zNonNegativeMoney.default(() => new Decimal(0));
const tax = zNonNegativeMoney.default(() => new Decimal(0));
const notes = zOptionalText(500);

const buySchema = z.object({
  type: z.literal("BUY"),
  date: zDateOnly,
  quantity: zQuantity,
  price: zPrice,
  fee,
  tax,
  /** false = aset lama/pindahan: posisi dicatat tanpa mengurangi kas di akun broker. */
  withCashFlow: z.boolean().default(true),
  notes,
});
const sellSchema = z.object({
  type: z.literal("SELL"),
  date: zDateOnly,
  quantity: zQuantity,
  price: zPrice,
  fee,
  tax,
  notes,
});
const dividendSchema = z.object({
  type: z.literal("DIVIDEND"),
  date: zDateOnly,
  /** Dividen kotor; kas masuk = gross − pajak − fee (harus > 0). */
  grossAmount: zPositiveMoney,
  tax,
  fee,
  notes,
});
const splitSchema = z.object({
  type: z.literal("SPLIT"),
  date: zDateOnly,
  /** 5 = split 1:5 (kuantitas ×5); 0.2 = reverse split 5:1. */
  ratio: zSplitRatio,
  notes,
});

/** Transaksi investasi (BUY | SELL | DIVIDEND | SPLIT). Tipe tidak bisa diganti saat mengubah transaksi. */
export const investmentTxSchema = z.discriminatedUnion("type", [buySchema, sellSchema, dividendSchema, splitSchema], {
  error: "Jenis transaksi tidak didukung. Pilih BUY, SELL, DIVIDEND, atau SPLIT.",
});
export type InvestmentTxInput = z.infer<typeof investmentTxSchema>;

export const priceSchema = z.object({ date: zDateOnly, price: zPrice });
export type PriceInput = z.infer<typeof priceSchema>;

export const portfolioQuery = z.object({
  /** Kosong = hari ini. */
  asOf: zDateOnly.optional(),
  includeArchived: zQueryBool.default(false),
});
export type PortfolioQuery = z.infer<typeof portfolioQuery>;

