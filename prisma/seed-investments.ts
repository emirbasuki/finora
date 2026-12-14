/**
 * Data investasi contoh untuk user dev (Tahap 8), dibuat lewat SERVICE aplikasi (validasi, replay, ledger, audit).
 *
 * Idempoten: transfer BCA -> RDN memakai idempotencyKey; tiap aset dicari berdasarkan (akun, kelas, simbol)
 * dan seluruh transaksi/harganya hanya dibuat saat asetnya baru. Tanggal relatif terhadap hari ini.
 */
import { addDays, addMonths, endOfMonth, startOfMonth, today, type DateOnly } from "../src/lib/dates";
import { money } from "../src/lib/money";
import { db } from "../src/server/db";
import { createInvestmentSchema, investmentTxSchema, priceSchema } from "../src/server/modules/investments/investments.schema";
import { addInvestmentTransaction, createInvestment, upsertAssetPrice } from "../src/server/modules/investments/investments.service";
import { createTransaction } from "../src/server/modules/transactions/transactions.service";

export type InvestmentSeedResult = { created: { assets: number; transactions: number; prices: number }; skipped: number };

const RDN_NAME = "RDN Saham";
const TRANSFER_KEY = "seed:invest:transfer";
const TRANSFER_AMOUNT = 15_000_000;

type Trade = Record<string, unknown>;
type SeedAsset = {
  assetClass: "ID_STOCK" | "MUTUAL_FUND";
  symbol: string;
  name: string;
  /** Hari sebelum hari ini -> transaksi. */
  trades: { daysAgo: number; trade: Trade }[];
  /** Harga akhir bulan dalam satuan sebelum split (indeks 0 = bulan lalu, dst); setelah tanggal split dibagi rasio. */
  monthEndPrices: string[];
  /** Saat split terjadi (hari sebelum hari ini) dan rasionya. */
  split?: { daysAgo: number; ratio: number };
};

const ASSETS: SeedAsset[] = [
  {
    assetClass: "ID_STOCK",
    symbol: "BBCA",
    name: "Bank Central Asia",
    trades: [
      { daysAgo: 100, trade: { type: "BUY", quantity: "200", price: "9000", fee: "2700" } }, // 2 lot
      { daysAgo: 70, trade: { type: "BUY", quantity: "300", price: "9200", fee: "4140" } }, // 3 lot
      { daysAgo: 40, trade: { type: "SELL", quantity: "100", price: "9800", fee: "1470", tax: "980" } }, // jual 1 lot
      { daysAgo: 20, trade: { type: "DIVIDEND", grossAmount: "175000", tax: "17500" } },
    ],
    monthEndPrices: ["9650", "9500", "9300", "9100"],
  },
  {
    assetClass: "ID_STOCK",
    symbol: "TLKM",
    name: "Telkom Indonesia",
    // Contoh stock split 1:5 (harga & kuantitas disesuaikan otomatis).
    trades: [
      { daysAgo: 110, trade: { type: "BUY", quantity: "500", price: "3800", fee: "2850" } },
      { daysAgo: 60, trade: { type: "SPLIT", ratio: "5" } },
    ],
    monthEndPrices: ["3900", "3850", "3700", "3650"],
    split: { daysAgo: 60, ratio: 5 },
  },
  {
    assetClass: "MUTUAL_FUND",
    symbol: "BIBIT-PU",
    name: "Reksa Dana Pasar Uang",
    trades: [
      { daysAgo: 90, trade: { type: "BUY", quantity: "1234.5678", price: "1500.1234" } },
      { daysAgo: 45, trade: { type: "BUY", quantity: "345.6789", price: "1508.5" } },
    ],
    monthEndPrices: ["1515.25", "1512.4", "1509.1", "1503.75"],
  },
];

export async function seedInvestments(userId: string): Promise<InvestmentSeedResult> {
  const now = today();
  const created = { assets: 0, transactions: 0, prices: 0 };
  let skipped = 0;

  // Akun RDN: pakai akun INVESTMENT dev yang ada; bila belum ada (seed lama), jangan membuat akun baru di sini.
  const rdn =
    (await db.account.findUnique({ where: { userId_name: { userId, name: RDN_NAME } }, select: { id: true, type: true } })) ??
    (await db.account.findFirst({ where: { userId, type: "INVESTMENT", archivedAt: null }, select: { id: true, type: true } }));
  if (!rdn || rdn.type !== "INVESTMENT") {
    console.warn("Akun INVESTMENT dev tidak ditemukan: seed investasi dilewati.");
    return { created, skipped };
  }
  const bank = await db.account.findUnique({ where: { userId_name: { userId, name: "BCA" } }, select: { id: true } });
  if (!bank) throw new Error('Akun seed "BCA" tidak ada');

  // --- Dana masuk ke RDN ----------------------------------------------------
  const transfer = await createTransaction(
    userId,
    {
      type: "TRANSFER",
      fromAccountId: bank.id,
      toAccountId: rdn.id,
      amount: money(TRANSFER_AMOUNT),
      date: addDays(now, -115),
      description: "Top up RDN untuk investasi",
      notes: null,
      idempotencyKey: TRANSFER_KEY,
    },
    { source: "MANUAL" },
  );
  if (transfer.replayed) skipped++;
  else created.transactions++;

  // --- Aset, transaksi, dan harga akhir bulan --------------------------------
  for (const a of ASSETS) {
    const exists = await db.investment.findFirst({
      where: { userId, accountId: rdn.id, assetClass: a.assetClass, symbol: a.symbol },
      select: { id: true },
    });
    if (exists) {
      skipped++;
      continue;
    }
    const inv = await createInvestment(
      userId,
      createInvestmentSchema.parse({ accountId: rdn.id, assetClass: a.assetClass, symbol: a.symbol, name: a.name }),
    );
    created.assets++;
    for (const t of a.trades) {
      await addInvestmentTransaction(userId, inv.id, investmentTxSchema.parse({ date: addDays(now, -t.daysAgo), ...t.trade }));
      created.transactions++;
    }

    const firstTrade = addDays(now, -Math.max(...a.trades.map((t) => t.daysAgo)));
    const splitDate = a.split ? addDays(now, -a.split.daysAgo) : null;
    for (const [i, base] of a.monthEndPrices.entries()) {
      const date: DateOnly = endOfMonth(addMonths(startOfMonth(now), -(i + 1)));
      if (date <= firstTrade) continue;
      // Setelah split, harga yang dicatat adalah harga per lembar baru.
      const price = (splitDate && a.split && date >= splitDate ? money(base).dividedBy(a.split.ratio) : money(base)).toFixed(4);
      await upsertAssetPrice(userId, inv.id, priceSchema.parse({ date, price }));
      created.prices++;
    }
  }
  return { created, skipped };
}
