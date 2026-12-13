"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Check, Copy, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { FormField } from "@/components/shared/form-field";
import { apiFetch } from "@/lib/api-client";
import { formatDateTime } from "@/lib/dates";
import { createApiTokenSchema } from "@/server/modules/api-tokens/api-tokens.schema";
import { API_SCOPES, type ApiScope } from "@/server/modules/api-tokens/scopes";
import type { z } from "zod";

type Token = {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
};

type FormInput = z.input<typeof createApiTokenSchema>;
type FormOutput = z.output<typeof createApiTokenSchema>;

const EXPIRY_OPTIONS = [
  { value: "30", label: "30 hari" },
  { value: "90", label: "90 hari" },
  { value: "365", label: "1 tahun" },
  { value: "never", label: "Tidak kedaluwarsa" },
] as const;

export function ApiTokensCard({ tokens }: { tokens: Token[] }) {
  const router = useRouter();
  const [revealed, setRevealed] = useState<{ name: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [expiry, setExpiry] = useState<string>("365");

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormInput, unknown, FormOutput>({
    resolver: zodResolver(createApiTokenSchema),
    defaultValues: { name: "", scopes: ["transactions:write", "accounts:read"], expiresInDays: 365 },
  });

  async function onSubmit(values: FormOutput) {
    try {
      const expiresInDays = expiry === "never" ? null : (Number(expiry) as 30 | 90 | 365);
      const result = await apiFetch<{ token: string; apiToken: Token }>("/api/v1/tokens", {
        method: "POST",
        body: { ...values, expiresInDays },
      });
      setRevealed({ name: result.apiToken.name, token: result.token });
      setCopied(false);
      reset();
      setExpiry("365");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal membuat token.");
    }
  }

  async function revoke(id: string) {
    try {
      await apiFetch(`/api/v1/tokens/${id}`, { method: "DELETE" });
      toast.success("Token dicabut. Shortcut yang memakainya tidak akan berfungsi lagi.");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mencabut token.");
    }
  }

  async function copy(token: string) {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      toast.error("Tidak bisa menyalin otomatis. Salin manual.");
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Token API</CardTitle>
        <CardDescription>
          Untuk iOS Shortcut (Back Tap) dan Excel Power Query. Perlakukan seperti password: siapa pun yang memegang
          token bisa mengakses data sesuai hak aksesnya.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {revealed ? (
          <div role="status" className="space-y-2 rounded-lg border border-emerald-600/40 bg-emerald-600/5 p-4">
            <p className="text-sm font-medium">Token &quot;{revealed.name}&quot; dibuat. Salin sekarang; token ini tidak akan ditampilkan lagi.</p>
            <div className="flex gap-2">
              <Input readOnly value={revealed.token} className="font-mono text-xs" aria-label="Token API baru" onFocus={(e) => e.currentTarget.select()} />
              <Button type="button" variant="outline" onClick={() => copy(revealed.token)} aria-label="Salin token">
                {copied ? <Check /> : <Copy />}
              </Button>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={() => setRevealed(null)}>
              Sudah saya simpan
            </Button>
          </div>
        ) : null}

        <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4 rounded-lg border p-4">
          <p className="text-sm font-medium">Buat token baru</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="token-name" label="Nama" error={errors.name?.message} hint='Contoh: "iPhone Shortcut"'>
              {(field) => <Input {...field} {...register("name")} />}
            </FormField>
            <div className="space-y-1.5">
              <Label htmlFor="token-expiry">Masa berlaku</Label>
              <select
                id="token-expiry"
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
                className="h-9 w-full rounded-md border bg-transparent px-3 text-sm"
              >
                {EXPIRY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <fieldset className="space-y-2" aria-describedby={errors.scopes ? "token-scopes-error" : undefined}>
            <legend className="text-sm font-medium">Hak akses</legend>
            {(Object.entries(API_SCOPES) as [ApiScope, string][]).map(([scope, label]) => (
              <label key={scope} className="flex items-center gap-2 text-sm">
                <input type="checkbox" value={scope} className="size-4 accent-primary" {...register("scopes")} />
                {label} <code className="text-xs text-muted-foreground">{scope}</code>
              </label>
            ))}
            {errors.scopes ? (
              <p id="token-scopes-error" className="text-sm text-destructive">
                {errors.scopes.message}
              </p>
            ) : null}
          </fieldset>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? "Membuat…" : "Buat token"}
          </Button>
        </form>

        {tokens.length === 0 ? (
          <EmptyState icon={KeyRound} title="Belum ada token" description="Buat token untuk menghubungkan iOS Shortcut atau Excel." />
        ) : (
          <ul className="divide-y">
            {tokens.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 py-3">
                <KeyRound className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-medium">
                    {t.name} <code className="text-xs text-muted-foreground">{t.tokenPrefix}…</code>
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {t.scopes.map((s) => (
                      <Badge key={s} variant="outline" className="font-mono text-[10px]">
                        {s}
                      </Badge>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Dibuat {formatDateTime(t.createdAt)} ·{" "}
                    {t.lastUsedAt ? `terakhir dipakai ${formatDateTime(t.lastUsedAt)}` : "belum pernah dipakai"} ·{" "}
                    {t.expiresAt ? `berlaku s.d. ${formatDateTime(t.expiresAt)}` : "tidak kedaluwarsa"}
                  </p>
                </div>
                <ConfirmDialog
                  trigger={<Button variant="ghost" size="sm" />}
                  triggerLabel="Cabut"
                  title={`Cabut token "${t.name}"?`}
                  description="Aplikasi yang memakai token ini langsung kehilangan akses. Tindakan ini tidak bisa dibatalkan."
                  confirmLabel="Cabut token"
                  onConfirm={() => revoke(t.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
