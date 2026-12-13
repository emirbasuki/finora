"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu } from "lucide-react";
import { cn } from "@/lib/utils";
import { useSidebar } from "@/components/ui/sidebar";
import { MOBILE_NAV_HREFS, NAV_GROUPS, isActivePath, isAvailable } from "./nav-items";

const items = NAV_GROUPS.flatMap((g) => g.items).filter((i) => MOBILE_NAV_HREFS.includes(i.href));

/** Bar navigasi bawah untuk layar kecil; menu lengkap dibuka lewat tombol "Menu". */
export function MobileNav() {
  const pathname = usePathname();
  const { openMobile, setOpenMobile } = useSidebar();

  return (
    <nav
      aria-label="Navigasi utama"
      className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
    >
      <ul className="grid grid-cols-5">
        {items.map((item) => {
          const Icon = item.icon;
          const available = isAvailable(item);
          const active = isActivePath(pathname, item.href);
          const className = cn(
            "flex flex-col items-center gap-1 py-2 text-[11px]",
            active ? "text-primary" : "text-muted-foreground",
            !available && "opacity-40",
          );
          return (
            <li key={item.href}>
              {available ? (
                <Link href={item.href} className={className} aria-current={active ? "page" : undefined}>
                  <Icon className="size-5" />
                  {item.title}
                </Link>
              ) : (
                <span className={className}>
                  <Icon className="size-5" aria-hidden />
                  {item.title}
                  <span className="sr-only"> (segera tersedia)</span>
                </span>
              )}
            </li>
          );
        })}
        <li>
          <button
            type="button"
            onClick={() => setOpenMobile(true)}
            aria-haspopup="dialog"
            aria-expanded={openMobile}
            className="flex w-full flex-col items-center gap-1 py-2 text-[11px] text-muted-foreground"
          >
            <Menu className="size-5" />
            Menu
          </button>
        </li>
      </ul>
    </nav>
  );
}
