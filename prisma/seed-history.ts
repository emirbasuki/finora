/**
 * Riwayat transaksi contoh ±6 bulan untuk user dev, dibuat lewat SERVICE yang sama dengan
 * aplikasi (validasi, aturan ledger, biaya transfer, audit log).
 *
 * Deterministik & idempoten: angka acak diturunkan dari tanggal, dan setiap transaksi punya
 * idempotencyKey "seed:v2:<tanggal>:<slot>", sehingga menjalankan seed ulang tidak membuat dobel
 * (hari baru sejak seed terakhir akan ditambahkan).
 */
import { addDays, addMonths, compareDates, startOfMonth, today, type DateOnly } from "../src/lib/dates";
import { money } from "../src/lib/money";
import { db } from "../src/server/db";
import { createTransaction } from "../src/server/modules/transactions/transactions.service";

/** PRNG kecil (mulberry32) dengan seed dari string tanggal. */
function rng(seedText: string) {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) {
    h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Planned =
  | { kind: "EXPENSE" | "INCOME"; account: string; category: string; amount: number; description: string; shortcut?: boolean; refund?: boolean }
  | { kind: "TRANSFER"; from: string; to: string; amount: number; fee?: number; description: string };

const FOOD = ["Nasi padang", "Bakso", "Mie ayam", "Sate ayam", "Nasi goreng", "Warteg", "Ayam geprek", "Soto"];
const COFFEE = ["Kopi susu", "Es teh", "Roti", "Martabak", "Boba"];
const SHOP = ["Tokopedia", "Shopee", "Uniqlo", "Gramedia", "IKEA"];
const FUN = ["Bioskop", "Karaoke", "Konser", "Bowling"];

/** Rencana transaksi untuk satu hari (urutan = slot idempotensi). */
function planDay(date: DateOnly): Planned[] {
  const r = rng(date);
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]!;
  const round = (n: number, step = 500) => Math.round(n / step) * step;
  const day = Number(date.slice(8, 10));
  const p: Planned[] = [];

  // Bulanan
  if (day === 1) p.push({ kind: "EXPENSE", account: "Mandiri", category: "Tempat Tinggal", amount: 3_000_000, description: "Sewa kos" });
  if (day === 1) p.push({ kind: "TRANSFER", from: "BCA", to: "Dompet", amount: 500_000, description: "Tarik tunai ATM" });
  if (day === 3) p.push({ kind: "EXPENSE", account: "BCA", category: "Listrik", amount: round(320_000 + r() * 120_000, 1000), description: "Token listrik" });
  if (day === 4) p.push({ kind: "EXPENSE", account: "BCA", category: "Internet", amount: 385_000, description: "IndiHome" });
  if (day === 5) p.push({ kind: "TRANSFER", from: "BCA", to: "Kartu Kredit BCA", amount: 1_250_000, description: "Bayar tagihan kartu kredit" });
  if (day === 8) p.push({ kind: "EXPENSE", account: "Kartu Kredit BCA", category: "Langganan", amount: 186_000, description: "Netflix + Spotify" });
  if (day === 10) p.push({ kind: "EXPENSE", account: "GoPay", category: "Pulsa & Data", amount: 100_000, description: "Paket data" });
  if (day === 25) {
    p.push({ kind: "INCOME", account: "BCA", category: "Gaji", amount: 12_500_000, description: "Gaji bulanan" });
    p.push({ kind: "INCOME", account: "Tabungan Darurat", category: "Bunga Tabungan & Deposito", amount: round(45_000 + r() * 15_000, 1), description: "Bunga tabungan" });
  }
  if (day === 26) {
    p.push({ kind: "TRANSFER", from: "BCA", to: "Tabungan Darurat", amount: 1_500_000, description: "Sisihkan dana darurat" });
    p.push({ kind: "TRANSFER", from: "BCA", to: "Mandiri", amount: 3_200_000, fee: 2_500, description: "Transfer untuk sewa (BI-FAST)" });
  }
  if (day === 28) p.push({ kind: "EXPENSE", account: "BCA", category: "Biaya Admin & Bank", amount: 15_000, description: "Biaya admin bulanan" });

  // Mingguan (pakai hari dalam bulan agar deterministik)
  if (day % 7 === 2) p.push({ kind: "TRANSFER", from: "BCA", to: "GoPay", amount: 250_000, fee: 1_000, description: "Top up GoPay" });
  if (day % 14 === 6) p.push({ kind: "TRANSFER", from: "BCA", to: "OVO", amount: 100_000, fee: 1_000, description: "Top up OVO" });
  if (day % 7 === 6) p.push({ kind: "EXPENSE", account: "BCA", category: "Belanja Dapur", amount: round(250_000 + r() * 200_000), description: pick(["Superindo", "Alfamart", "Indomaret", "Pasar"]) });

  // Harian
  p.push({ kind: "EXPENSE", account: r() < 0.6 ? "GoPay" : "Dompet", category: "Makan di Luar", amount: round(18_000 + r() * 35_000), description: pick(FOOD), shortcut: r() < 0.5 });
  if (r() < 0.5) p.push({ kind: "EXPENSE", account: pick(["GoPay", "OVO", "Dompet"]), category: "Kopi & Jajan", amount: round(8_000 + r() * 30_000), description: pick(COFFEE), shortcut: true });
  if (r() < 0.45) p.push({ kind: "EXPENSE", account: "GoPay", category: "Ojek & Taksi Online", amount: round(12_000 + r() * 30_000), description: pick(["GoRide", "GoCar"]), shortcut: r() < 0.5 });
  if (r() < 0.15) p.push({ kind: "EXPENSE", account: "OVO", category: "Parkir & Tol", amount: round(5_000 + r() * 20_000), description: "Parkir" });
  if (r() < 0.08) p.push({ kind: "EXPENSE", account: "Kartu Kredit BCA", category: "Belanja", amount: round(150_000 + r() * 450_000, 1000), description: pick(SHOP) });
  if (r() < 0.05) p.push({ kind: "EXPENSE", account: "Kartu Kredit BCA", category: "Hiburan", amount: round(60_000 + r() * 200_000, 1000), description: pick(FUN) });
  if (r() < 0.02) p.push({ kind: "EXPENSE", account: "Kartu Kredit BCA", category: "Belanja", amount: round(80_000 + r() * 120_000, 1000), description: "Refund barang rusak", refund: true });
  if (r() < 0.03) p.push({ kind: "EXPENSE", account: "BCA", category: "Kesehatan", amount: round(75_000 + r() * 250_000, 1000), description: pick(["Apotek", "Klinik"]) });
  return p;
}

/** Naikkan versi bila pola riwayat diubah: versi lama dihapus lalu dibuat ulang. */
const SEED_KEY_PREFIX = "seed:v2:";

export async function seedHistory(userId: string): Promise<{ created: number; skipped: number }> {
  // Riwayat seed versi lama (hanya data seed, bukan input pengguna) dihapus permanen.
  await db.transaction.deleteMany({
    where: { userId, idempotencyKey: { startsWith: "seed:v" }, NOT: { idempotencyKey: { startsWith: SEED_KEY_PREFIX } } },
  });

  const accounts = await db.account.findMany({ where: { userId }, select: { id: true, name: true } });
  const categories = await db.category.findMany({ where: { userId }, select: { id: true, name: true } });
  const accountId = (name: string) => {
    const a = accounts.find((x) => x.name === name);
    if (!a) throw new Error(`Akun seed "${name}" tidak ada`);
    return a.id;
  };
  const categoryId = (name: string) => {
    const c = categories.find((x) => x.name === name);
    if (!c) throw new Error(`Kategori seed "${name}" tidak ada`);
    return c.id;
  };

  const end = today();
  let date = startOfMonth(addMonths(end, -5));
  let created = 0;
  let skipped = 0;

  while (compareDates(date, end) <= 0) {
    const plans = planDay(date);
    for (const [slot, p] of plans.entries()) {
      const idempotencyKey = `${SEED_KEY_PREFIX}${date}:${slot}`;
      const common = { date, description: p.description, notes: null, idempotencyKey };
      const result =
        p.kind === "TRANSFER"
          ? await createTransaction(
              userId,
              {
                type: "TRANSFER",
                fromAccountId: accountId(p.from),
                toAccountId: accountId(p.to),
                amount: money(p.amount),
                fee: p.fee ? money(p.fee) : undefined,
                ...common,
              },
              { source: "MANUAL" },
            )
          : await createTransaction(
              userId,
              {
                type: p.kind,
                accountId: accountId(p.account),
                categoryId: categoryId(p.category),
                amount: money(p.amount),
                isRefund: p.refund ?? false,
                ...common,
              },
              { source: p.kind === "EXPENSE" && p.shortcut ? "SHORTCUT" : "MANUAL" },
            );
      if (result.replayed) skipped++;
      else created++;
    }
    date = addDays(date, 1);
  }
  return { created, skipped };
}
