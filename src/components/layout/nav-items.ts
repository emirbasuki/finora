import {
  ArrowLeftRight,
  BadgeCheck,
  ChartPie,
  FileText,
  HandCoins,
  LayoutDashboard,
  type LucideIcon,
  PiggyBank,
  Repeat,
  Settings,
  Tags,
  Target,
  TrendingUp,
  Wallet,
} from "lucide-react";

export type NavItem = {
  title: string;
  href: string;
  icon: LucideIcon;
  /** Tahap roadmap saat halaman ini dibangun. Item yang belum tersedia ditampilkan nonaktif. */
  stage: number;
};

export type NavGroup = { label: string; items: NavItem[] };

/** Tahap terakhir yang sudah selesai. Naikkan setiap kali satu tahap rampung. */
export const CURRENT_STAGE = 8;

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Ringkasan",
    items: [{ title: "Dashboard", href: "/dashboard", icon: LayoutDashboard, stage: 3 }],
  },
  {
    label: "Keuangan",
    items: [
      { title: "Transaksi", href: "/transactions", icon: ArrowLeftRight, stage: 5 },
      { title: "Akun", href: "/accounts", icon: Wallet, stage: 5 },
      { title: "Transaksi Berulang", href: "/recurring", icon: Repeat, stage: 7 },
      { title: "Rekonsiliasi", href: "/reconcile", icon: BadgeCheck, stage: 5 },
      { title: "Kategori", href: "/categories", icon: Tags, stage: 5 },
    ],
  },
  {
    label: "Perencanaan",
    items: [
      { title: "Budget", href: "/budgets", icon: PiggyBank, stage: 7 },
      { title: "Tujuan Tabungan", href: "/goals", icon: Target, stage: 7 },
      { title: "Utang & Piutang", href: "/debts", icon: HandCoins, stage: 7 },
    ],
  },
  {
    label: "Investasi",
    items: [{ title: "Portofolio", href: "/investments", icon: TrendingUp, stage: 8 }],
  },
  {
    label: "Analisis",
    items: [
      { title: "Analitik", href: "/analytics", icon: ChartPie, stage: 9 },
      { title: "Laporan", href: "/reports", icon: FileText, stage: 9 },
    ],
  },
];

export const SETTINGS_ITEM: NavItem = { title: "Pengaturan", href: "/settings", icon: Settings, stage: 4 };

/** Item utama di bar navigasi bawah (mobile). */
export const MOBILE_NAV_HREFS = ["/dashboard", "/transactions", "/budgets", "/investments"];

export function isAvailable(item: NavItem) {
  return item.stage <= CURRENT_STAGE;
}

export function isActivePath(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function findNavItem(pathname: string): NavItem | undefined {
  return [...NAV_GROUPS.flatMap((g) => g.items), SETTINGS_ITEM].find((i) => isActivePath(pathname, i.href));
}
