"use client";

import { useRouter } from "next/navigation";
import { Monitor, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { apiFetch } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { formatDateTime } from "@/lib/dates";

type Session = {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: Date;
  updatedAt: Date;
  current: boolean;
};

/** Ringkasan user agent yang cukup untuk mengenali perangkat. */
function describeDevice(ua: string | null): { label: string; mobile: boolean } {
  if (!ua) return { label: "Perangkat tidak dikenal", mobile: false };
  const mobile = /iPhone|iPad|Android|Mobile/i.test(ua);
  const os = /iPhone|iPad/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac OS X/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : "OS lain";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Chrome\//.test(ua)
      ? "Chrome"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Safari\//.test(ua)
          ? "Safari"
          : /Shortcuts|CFNetwork/.test(ua)
            ? "Aplikasi iOS"
            : "Browser lain";
  return { label: `${browser} di ${os}`, mobile };
}

/** IP untuk ditampilkan. Better Auth menormalkan IPv6 ke prefix /64, jadi ::1 tampil sebagai nol semua. */
function displayIp(ip: string | null): string {
  if (!ip) return "IP tidak diketahui";
  if (ip === "127.0.0.1" || /^[0:]+(1)?$/.test(ip)) return "localhost";
  return ip;
}

export function SessionsCard({ sessions }: { sessions: Session[] }) {
  const router = useRouter();
  const others = sessions.filter((s) => !s.current);

  async function revoke(id: string) {
    try {
      await apiFetch(`/api/v1/sessions/${id}`, { method: "DELETE" });
      toast.success("Sesi dicabut.");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mencabut sesi.");
    }
  }

  async function revokeOthers() {
    const { error } = await authClient.revokeOtherSessions();
    if (error) {
      toast.error("Gagal mengeluarkan perangkat lain.");
      return;
    }
    toast.success("Semua perangkat lain sudah dikeluarkan.");
    router.refresh();
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="space-y-1.5">
          <CardTitle>Sesi aktif</CardTitle>
          <CardDescription>Perangkat yang sedang masuk ke akunmu.</CardDescription>
        </div>
        {others.length > 0 ? (
          <ConfirmDialog
            trigger={<Button variant="outline" size="sm" />}
            triggerLabel="Keluarkan semua lainnya"
            title="Keluarkan semua perangkat lain?"
            description={`${others.length} sesi lain akan diakhiri. Perangkat ini tetap masuk.`}
            confirmLabel="Keluarkan"
            onConfirm={revokeOthers}
          />
        ) : null}
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {sessions.map((s) => {
            const device = describeDevice(s.userAgent);
            const Icon = device.mobile ? Smartphone : Monitor;
            return (
              <li key={s.id} className="flex items-center gap-3 py-3">
                <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {device.label}
                    {s.current ? <Badge variant="secondary">Perangkat ini</Badge> : null}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {displayIp(s.ipAddress)} · aktif {formatDateTime(s.updatedAt)}
                  </p>
                </div>
                {!s.current ? (
                  <ConfirmDialog
                    trigger={<Button variant="ghost" size="sm" />}
                    triggerLabel="Cabut"
                    title="Cabut sesi ini?"
                    description={`${device.label} akan langsung keluar.`}
                    confirmLabel="Cabut sesi"
                    onConfirm={() => revoke(s.id)}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
