"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Ban,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Target,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/shared/empty-state";
import { MoneyText } from "@/components/shared/money-text";
import { PageHeader } from "@/components/shared/page-header";
import { ProgressBar } from "@/components/shared/progress-bar";
import { apiFetch } from "@/lib/api-client";
import { formatDate, formatDateTime } from "@/lib/dates";
import { GOAL_STATUS_LABELS } from "@/lib/finance-labels";
import { formatPercent } from "@/lib/money";
import type { GoalView } from "@/server/modules/goals/goals.service";
import { ContributionDialog } from "./contribution-dialog";
import { GoalFormDialog, type GoalAccount } from "./goal-form-dialog";

type Props = { goals: GoalView[]; accounts: GoalAccount[] };

const STATUS_VARIANT = {
  ACTIVE: "secondary",
  ACHIEVED: "default",
  CANCELLED: "outline",
} as const;

export function GoalsView({ goals, accounts }: Props) {
  const router = useRouter();
  const [formOpen, setFormOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [editing, setEditing] = useState<GoalView | null>(null);
  const [contribution, setContribution] = useState<{
    goal: GoalView;
    direction: "DEPOSIT" | "WITHDRAWAL";
    key: number;
  } | null>(null);
  const [contributionOpen, setContributionOpen] = useState(false);

  function openForm(item: GoalView | null) {
    setEditing(item);
    setFormKey((k) => k + 1);
    setFormOpen(true);
  }

  function openContribution(
    goal: GoalView,
    direction: "DEPOSIT" | "WITHDRAWAL",
  ) {
    setContribution((c) => ({ goal, direction, key: (c?.key ?? 0) + 1 }));
    setContributionOpen(true);
  }

  async function act(fn: () => Promise<unknown>, success: string) {
    try {
      await fn();
      toast.success(success);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal.");
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Tujuan Tabungan"
        description="Kumpulkan dana untuk liburan, dana darurat, atau rencana besar lainnya."
        actions={
          <Button onClick={() => openForm(null)}>
            <Plus /> Tambah
          </Button>
        }
      />

      {goals.length === 0 ? (
        <EmptyState
          icon={Target}
          title="Belum ada tujuan tabungan"
          description="Buat tujuan dengan target dan tenggat untuk melihat berapa yang perlu disisihkan tiap bulan."
          action={
            <Button onClick={() => openForm(null)}>
              <Plus /> Buat tujuan
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {goals.map((g) => {
            const percent = formatPercent(String(g.ratio), 0);
            const cancelled = g.status === "CANCELLED";
            return (
              <Card key={g.id} className={cancelled ? "opacity-70" : undefined}>
                <CardHeader>
                  <div className="min-w-0 space-y-1">
                    <CardTitle className="flex flex-wrap items-center gap-2">
                      <span className="truncate">{g.name}</span>
                      <Badge variant={STATUS_VARIANT[g.status]}>
                        {GOAL_STATUS_LABELS[g.status]}
                      </Badge>
                    </CardTitle>
                    <p className="text-xs text-muted-foreground">
                      {g.deadline
                        ? `Tenggat ${formatDate(g.deadline)}`
                        : "Tanpa tenggat"}
                      {g.linkedAccountName ? ` · ${g.linkedAccountName}` : ""}
                    </p>
                  </div>
                  <CardAction>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Aksi untuk ${g.name}`}
                          />
                        }
                      >
                        <MoreHorizontal />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-44">
                        <DropdownMenuItem onClick={() => openForm(g)}>
                          <Pencil /> Ubah
                        </DropdownMenuItem>
                        {cancelled ? (
                          <DropdownMenuItem
                            onClick={() =>
                              act(
                                () =>
                                  apiFetch(`/api/v1/goals/${g.id}`, {
                                    method: "PATCH",
                                    body: { status: "ACTIVE" },
                                  }),
                                "Tujuan dibuka kembali.",
                              )
                            }
                          >
                            <RotateCcw /> Buka kembali
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem
                            onClick={() =>
                              act(
                                () =>
                                  apiFetch(`/api/v1/goals/${g.id}`, {
                                    method: "PATCH",
                                    body: { status: "CANCELLED" },
                                  }),
                                "Tujuan dibatalkan.",
                              )
                            }
                          >
                            <Ban /> Batalkan
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => {
                            if (
                              window.confirm(
                                `Hapus tujuan "${g.name}"? Transfer yang pernah dicatat tetap ada di transaksi.`,
                              )
                            ) {
                              void act(
                                () =>
                                  apiFetch(`/api/v1/goals/${g.id}`, {
                                    method: "DELETE",
                                  }),
                                "Tujuan dihapus.",
                              );
                            }
                          }}
                        >
                          <Trash2 /> Hapus
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </CardAction>
                </CardHeader>
                <CardContent className="space-y-3">
                  <ProgressBar
                    ratio={g.ratio}
                    tone={g.status === "ACHIEVED" ? "success" : "ok"}
                    label={`Tujuan ${g.name}`}
                    valueText={`${percent} terkumpul, ${GOAL_STATUS_LABELS[g.status]}`}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <p>
                      <MoneyText
                        value={g.collected}
                        currency={g.currency}
                        className="font-medium"
                      />{" "}
                      dari{" "}
                      <MoneyText value={g.targetAmount} currency={g.currency} />
                    </p>
                    <span className="tabular-nums">{percent}</span>
                  </div>

                  {g.status === "ACTIVE" ? (
                    <div className="space-y-1 text-sm text-muted-foreground">
                      <p>
                        Kurang{" "}
                        <MoneyText value={g.shortfall} currency={g.currency} />
                      </p>
                      {g.requiredPerMonth && g.monthsLeft ? (
                        <p>
                          Perlu{" "}
                          <MoneyText
                            value={g.requiredPerMonth}
                            currency={g.currency}
                          />{" "}
                          per bulan ({g.monthsLeft} bulan lagi)
                        </p>
                      ) : null}
                      <p className="flex flex-wrap items-center gap-2">
                        {g.estimatedDate
                          ? `Perkiraan tercapai ${formatDate(g.estimatedDate)}`
                          : "Perkiraan belum bisa dihitung (belum ada setoran 3 bulan terakhir)"}
                        {g.onTrack !== null ? (
                          <Badge
                            variant={g.onTrack ? "secondary" : "destructive"}
                          >
                            {g.onTrack ? "Sesuai jalur" : "Di luar jalur"}
                          </Badge>
                        ) : null}
                      </p>
                    </div>
                  ) : null}
                  {g.status === "ACHIEVED" && g.achievedAt ? (
                    <p className="text-sm text-muted-foreground">
                      Tercapai pada {formatDateTime(g.achievedAt)}
                    </p>
                  ) : null}

                  {!cancelled ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        onClick={() => openContribution(g, "DEPOSIT")}
                      >
                        <ArrowDownToLine /> Setor
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => openContribution(g, "WITHDRAWAL")}
                        disabled={g.collected === "0.0000"}
                      >
                        <ArrowUpFromLine /> Tarik
                      </Button>
                    </div>
                  ) : null}

                  {g.contributions.length > 0 ? (
                    <ul className="divide-y border-t pt-1 text-sm">
                      {g.contributions.slice(0, 5).map((c) => (
                        <li
                          key={c.id}
                          className="flex items-center gap-2 py-1.5"
                        >
                          <span className="min-w-0 flex-1 truncate text-muted-foreground">
                            {formatDate(c.date)}
                            {c.notes ? ` · ${c.notes}` : ""}
                            {c.hasTransfer ? " · dengan transfer" : ""}
                          </span>
                          <MoneyText
                            value={c.amount}
                            currency={g.currency}
                            colorize
                            showPlus
                          />
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Hapus kontribusi ${formatDate(c.date)}`}
                            onClick={() => {
                              if (
                                window.confirm(
                                  "Hapus kontribusi ini?" +
                                    (c.hasTransfer
                                      ? " Transfer terkait ikut dihapus."
                                      : ""),
                                )
                              ) {
                                void act(
                                  () =>
                                    apiFetch(
                                      `/api/v1/goals/${g.id}/contributions/${c.id}`,
                                      { method: "DELETE" },
                                    ),
                                  "Kontribusi dihapus.",
                                );
                              }
                            }}
                          >
                            <X />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <GoalFormDialog
        key={formKey}
        open={formOpen}
        onOpenChange={setFormOpen}
        item={editing}
        accounts={accounts}
      />
      {contribution ? (
        <ContributionDialog
          key={contribution.key}
          open={contributionOpen}
          onOpenChange={setContributionOpen}
          goal={contribution.goal}
          direction={contribution.direction}
          accounts={accounts}
        />
      ) : null}
    </div>
  );
}
