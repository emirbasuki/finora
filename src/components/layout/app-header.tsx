"use client";

import { usePathname } from "next/navigation";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { findNavItem } from "./nav-items";
import { NotificationBell } from "./notification-bell";

export function AppHeader() {
  const pathname = usePathname();
  const title = findNavItem(pathname)?.title ?? "Finora";

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur">
      <SidebarTrigger className="-ml-1 hidden md:inline-flex" />
      <Separator orientation="vertical" className="mr-1 hidden h-4 md:block" />
      <h1 className="text-sm font-medium">{title}</h1>
      <NotificationBell />
    </header>
  );
}
