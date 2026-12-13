import type { Metadata } from "next";
import { LayoutDashboard } from "lucide-react";
import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";

export const metadata: Metadata = { title: "Dashboard" };

export default function DashboardPage() {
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
