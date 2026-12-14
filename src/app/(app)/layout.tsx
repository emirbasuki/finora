import { cookies } from "next/headers";
import { AppHeader } from "@/components/layout/app-header";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { MobileNav } from "@/components/layout/mobile-nav";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { requireUser } from "@/server/auth/session";
import { ensureUserJobs } from "@/server/jobs/daily";

/** Layout aplikasi (wajib login): sidebar di desktop, bar navigasi bawah di mobile. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  // Buat transaksi berulang yang jatuh tempo (throttle & tidak pernah melempar).
  await ensureUserJobs(user.id);
  const sidebarState = (await cookies()).get("sidebar_state")?.value;

  return (
    <SidebarProvider defaultOpen={sidebarState !== "false"}>
      <AppSidebar user={user} />
      {/* min-w-0: tanpa ini item flex ikut melebar mengikuti tabel lebar dan seluruh halaman tergeser. */}
      <SidebarInset className="min-w-0">
        <AppHeader />
        <div className="mx-auto w-full max-w-6xl flex-1 p-4 pb-24 md:p-6 md:pb-6">{children}</div>
      </SidebarInset>
      <MobileNav />
    </SidebarProvider>
  );
}
