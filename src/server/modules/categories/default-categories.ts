import type { CategoryKind } from "@/generated/prisma/enums";

/**
 * Kategori bawaan yang dibuat untuk setiap user baru (dipakai seed & registrasi).
 *
 * `systemKey` menandai kategori yang dipakai logika sistem, mis. biaya transfer
 * otomatis masuk ke BANK_FEE. Kategori bersistem boleh diganti nama, tapi tidak dihapus.
 *
 * Catatan: tidak ada kategori pengeluaran "Investasi". Membeli aset investasi bukan
 * konsumsi; dicatat sebagai transaksi bertipe INVESTMENT (lihat docs/01-arsitektur.md §5.2).
 * Sengaja juga tidak ada "Hasil Investasi": laba jual aset masuk metrik realized P/L,
 * bukan pemasukan, agar tidak terhitung dua kali. Pemasukan dari investasi hanya
 * dividen (DIVIDEND) dan bunga tabungan/deposito (INTEREST_INCOME).
 */
export type DefaultCategory = {
  name: string;
  kind: CategoryKind;
  icon: string;
  systemKey?: string;
  children?: { name: string; icon: string }[];
};

export const DEFAULT_SYSTEM_KEYS = {
  BANK_FEE: "BANK_FEE",
  INTEREST_EXPENSE: "INTEREST_EXPENSE",
  OTHER_EXPENSE: "OTHER_EXPENSE",
  DIVIDEND: "DIVIDEND",
  INTEREST_INCOME: "INTEREST_INCOME",
  OTHER_INCOME: "OTHER_INCOME",
} as const;

export const DEFAULT_CATEGORIES: DefaultCategory[] = [
  // ---- Pengeluaran ----
  {
    name: "Makanan & Minuman",
    kind: "EXPENSE",
    icon: "utensils",
    children: [
      { name: "Makan di Luar", icon: "store" },
      { name: "Belanja Dapur", icon: "shopping-basket" },
      { name: "Kopi & Jajan", icon: "coffee" },
    ],
  },
  {
    name: "Transportasi",
    kind: "EXPENSE",
    icon: "car",
    children: [
      { name: "Bensin", icon: "fuel" },
      { name: "Ojek & Taksi Online", icon: "bike" },
      { name: "Parkir & Tol", icon: "square-parking" },
      { name: "Transportasi Umum", icon: "train-front" },
    ],
  },
  { name: "Belanja", kind: "EXPENSE", icon: "shopping-bag" },
  {
    name: "Tagihan & Utilitas",
    kind: "EXPENSE",
    icon: "receipt",
    children: [
      { name: "Listrik", icon: "zap" },
      { name: "Air", icon: "droplet" },
      { name: "Internet", icon: "wifi" },
      { name: "Pulsa & Data", icon: "smartphone" },
      { name: "Langganan", icon: "repeat" },
    ],
  },
  { name: "Kesehatan", kind: "EXPENSE", icon: "heart-pulse" },
  { name: "Pendidikan", kind: "EXPENSE", icon: "graduation-cap" },
  { name: "Hiburan", kind: "EXPENSE", icon: "clapperboard" },
  { name: "Tempat Tinggal", kind: "EXPENSE", icon: "house" },
  { name: "Asuransi", kind: "EXPENSE", icon: "shield" },
  { name: "Biaya Admin & Bank", kind: "EXPENSE", icon: "landmark", systemKey: "BANK_FEE" },
  { name: "Bunga Utang", kind: "EXPENSE", icon: "percent", systemKey: "INTEREST_EXPENSE" },
  { name: "Pengeluaran Lainnya", kind: "EXPENSE", icon: "circle-ellipsis", systemKey: "OTHER_EXPENSE" },

  // ---- Pemasukan ----
  { name: "Gaji", kind: "INCOME", icon: "briefcase" },
  { name: "Bisnis", kind: "INCOME", icon: "store" },
  { name: "Bonus", kind: "INCOME", icon: "gift" },
  { name: "Dividen", kind: "INCOME", icon: "coins", systemKey: "DIVIDEND" },
  { name: "Bunga Tabungan & Deposito", kind: "INCOME", icon: "piggy-bank", systemKey: "INTEREST_INCOME" },
  { name: "Pemasukan Lainnya", kind: "INCOME", icon: "circle-ellipsis", systemKey: "OTHER_INCOME" },
];
