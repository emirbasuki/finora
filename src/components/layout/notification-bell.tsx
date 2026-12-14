"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Bell, CheckCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { apiFetch } from "@/lib/api-client";
import { formatDateTime } from "@/lib/dates";
import { NOTIFICATION_TYPE_LABELS } from "@/lib/finance-labels";
import { cn } from "@/lib/utils";

type Item = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  href: string | null;
  read: boolean;
  createdAt: string;
};
type Payload = { items: Item[]; unreadCount: number };

/** Lonceng notifikasi di header: diambil saat mount dan setiap pindah halaman. */
export function NotificationBell() {
  const pathname = usePathname();
  const router = useRouter();
  const [data, setData] = useState<Payload>({ items: [], unreadCount: 0 });

  const load = useCallback(async () => {
    try {
      setData(await apiFetch<Payload>("/api/v1/notifications?limit=10"));
    } catch {
      // Notifikasi tidak kritis: gagal memuat tidak perlu mengganggu pengguna.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    apiFetch<Payload>("/api/v1/notifications?limit=10")
      .then((payload) => {
        if (!cancelled) setData(payload);
      })
      .catch(() => {
        // Notifikasi tidak kritis: gagal memuat tidak perlu mengganggu pengguna.
      });
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  async function markRead(body: { ids: string[] } | { all: true }) {
    try {
      await apiFetch("/api/v1/notifications/read", { method: "POST", body });
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menandai dibaca.");
    }
  }

  function open(item: Item) {
    if (!item.read) void markRead({ ids: [item.id] });
    if (item.href) router.push(item.href);
  }

  const unread = data.unreadCount;
  const label = unread > 0 ? `Notifikasi, ${unread} belum dibaca` : "Notifikasi, tidak ada yang belum dibaca";

  return (
    // Muat ulang saat dibuka: mutasi di halaman yang sama (router.refresh) tidak mengubah pathname.
    <DropdownMenu onOpenChange={(isOpen) => isOpen && void load()}>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="relative ml-auto" aria-label={label} />}>
        <Bell />
        {unread > 0 ? (
          <span
            aria-hidden
            className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] leading-none font-semibold text-white"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-2rem)]">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex items-center justify-between">
            <span>Notifikasi</span>
            {unread > 0 ? <span className="text-xs font-normal text-muted-foreground">{unread} belum dibaca</span> : null}
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {data.items.length === 0 ? (
          <p className="px-2 py-6 text-center text-sm text-muted-foreground">Belum ada notifikasi.</p>
        ) : (
          data.items.map((n) => (
            <DropdownMenuItem key={n.id} onClick={() => open(n)} className="flex-col items-start gap-0.5">
              <span className="flex w-full items-center gap-2">
                {!n.read ? <span aria-hidden className="size-2 shrink-0 rounded-full bg-primary" /> : null}
                <span className={cn("truncate text-sm", !n.read && "font-semibold")}>
                  {n.title}
                  {!n.read ? <span className="sr-only"> (belum dibaca)</span> : null}
                </span>
              </span>
              {n.body ? <span className="line-clamp-2 text-xs text-muted-foreground">{n.body}</span> : null}
              <span className="text-[11px] text-muted-foreground">
                {NOTIFICATION_TYPE_LABELS[n.type] ?? n.type} · {formatDateTime(n.createdAt)}
              </span>
            </DropdownMenuItem>
          ))
        )}
        {unread > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => void markRead({ all: true })}>
              <CheckCheck /> Tandai semua dibaca
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
