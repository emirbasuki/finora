import type { Metadata } from "next";
import { LayoutDashboard } from "lucide-react";
import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";
import { requireUser } from "@/server/auth/session";

export const metadata: Metadata = { title: "Dashboard" };

export default async function DashboardPage() {
  await requireUser(); // lihat aturan di requireUser(): setiap page memeriksa sesi sendiri
  return (
    <div className="space-y-6">
      <PageHeader title="Dashboard" description="Ringkasan aset, arus kas, dan budget kamu." />
      <EmptyState
        icon={LayoutDashboard}
        title="Belum ada data untuk diringkas"
        description="Ringkasan net worth, arus kas, dan grafik akan muncul di sini setelah akun dan transaksi dicatat."
      />
    </div>
  );
}
