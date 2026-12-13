import { cookies } from "next/headers";
import { AppHeader } from "@/components/layout/app-header";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { MobileNav } from "@/components/layout/mobile-nav";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";

/** Layout aplikasi: sidebar di desktop, bar navigasi bawah di mobile. Proteksi login ditambahkan di Tahap 4. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const sidebarState = (await cookies()).get("sidebar_state")?.value;

  return (
    <SidebarProvider defaultOpen={sidebarState !== "false"}>
      <AppSidebar />
      <SidebarInset>
        <AppHeader />
        <div className="mx-auto w-full max-w-6xl flex-1 p-4 pb-24 md:p-6 md:pb-6">{children}</div>
      </SidebarInset>
      <MobileNav />
    </SidebarProvider>
  );
}
