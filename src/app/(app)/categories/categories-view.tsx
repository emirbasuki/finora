"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Archive, ArchiveRestore, CornerDownRight, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/shared/page-header";
import { apiFetch } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { CategoryNode, CategoryView } from "@/server/modules/categories/categories.service";

type Kind = "EXPENSE" | "INCOME";

/** Dialog: tambah kategori/subkategori atau ganti nama. */
type EditorState =
  | { mode: "create"; kind: Kind; parent: CategoryView | null }
  | { mode: "rename"; category: CategoryView }
  | null;

export function CategoriesView({ categories }: { categories: CategoryNode[] }) {
  const router = useRouter();
  const [kind, setKind] = useState<Kind>("EXPENSE");
  const [showArchived, setShowArchived] = useState(false);
  const [editor, setEditor] = useState<EditorState>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  function openEditor(state: NonNullable<EditorState>) {
    setEditor(state);
    setName(state.mode === "rename" ? state.category.name : "");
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

  async function save() {
    if (!editor || !name.trim()) return;
    setSaving(true);
    try {
      if (editor.mode === "create") {
        await apiFetch("/api/v1/categories", {
          method: "POST",
          body: { name, kind: editor.kind, parentId: editor.parent?.id ?? null },
        });
        toast.success("Kategori ditambahkan.");
      } else {
        await apiFetch(`/api/v1/categories/${editor.category.id}`, { method: "PATCH", body: { name } });
        toast.success("Nama kategori diubah.");
      }
      setEditor(null);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan kategori.");
    } finally {
      setSaving(false);
    }
  }

  function renderActions(c: CategoryView, isParent: boolean) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Aksi untuk ${c.name}`} />}>
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          {isParent && !c.archivedAt ? (
            <DropdownMenuItem onClick={() => openEditor({ mode: "create", kind: c.kind, parent: c })}>
              <Plus /> Tambah subkategori
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => openEditor({ mode: "rename", category: c })}>
            <Pencil /> Ganti nama
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {c.archivedAt ? (
            <DropdownMenuItem
              onClick={() => act(() => apiFetch(`/api/v1/categories/${c.id}/archive`, { method: "DELETE" }), "Kategori diaktifkan.")}
            >
              <ArchiveRestore /> Aktifkan kembali
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              disabled={Boolean(c.systemKey)}
              onClick={() => act(() => apiFetch(`/api/v1/categories/${c.id}/archive`, { method: "POST" }), "Kategori diarsipkan.")}
            >
              <Archive /> Arsipkan
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            variant="destructive"
            disabled={Boolean(c.systemKey)}
            onClick={() => {
              if (window.confirm(`Hapus kategori "${c.name}"? Hanya bisa bila belum pernah dipakai.`)) {
                void act(() => apiFetch(`/api/v1/categories/${c.id}`, { method: "DELETE" }), "Kategori dihapus.");
              }
            }}
          >
            <Trash2 /> Hapus
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  function renderRow(c: CategoryView, child = false) {
    return (
      <div key={c.id} className={cn("flex items-center gap-2 py-2", child && "pl-6", c.archivedAt && "opacity-60")}>
        {child ? <CornerDownRight className="size-3.5 text-muted-foreground" aria-hidden /> : null}
        <span className={cn("flex-1 truncate text-sm", !child && "font-medium")}>{c.name}</span>
        {c.systemKey ? <Badge variant="secondary">Sistem</Badge> : null}
        {c.archivedAt ? <Badge variant="outline">Diarsipkan</Badge> : null}
        {renderActions(c, !child)}
      </div>
    );
  }

  const visible = (k: Kind) =>
    categories
      .filter((c) => c.kind === k && (showArchived || !c.archivedAt))
      .map((c) => ({ ...c, children: c.children.filter((ch) => showArchived || !ch.archivedAt) }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Kategori"
        description="Kelompokkan pemasukan dan pengeluaran. Subkategori ikut terhitung di kategori induknya."
        actions={
          <Button onClick={() => openEditor({ mode: "create", kind, parent: null })}>
            <Plus /> Tambah kategori
          </Button>
        }
      />

      <Tabs value={kind} onValueChange={(v) => setKind(v as Kind)}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="EXPENSE">Pengeluaran</TabsTrigger>
            <TabsTrigger value="INCOME">Pemasukan</TabsTrigger>
          </TabsList>
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            Tampilkan yang diarsipkan
          </label>
        </div>
        {(["EXPENSE", "INCOME"] as const).map((k) => (
          <TabsContent key={k} value={k}>
            <div className="grid gap-4 md:grid-cols-2">
              {visible(k).map((parent) => (
                <Card key={parent.id} size="sm">
                  <CardContent className="divide-y">
                    {renderRow(parent)}
                    {parent.children.map((ch) => (
                      renderRow(ch, true)
                    ))}
                  </CardContent>
                </Card>
              ))}
            </div>
          </TabsContent>
        ))}
      </Tabs>

      <Dialog open={editor !== null} onOpenChange={(o) => !o && setEditor(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editor?.mode === "rename"
                ? "Ganti nama kategori"
                : editor?.parent
                  ? `Subkategori untuk ${editor.parent.name}`
                  : `Kategori ${editor?.kind === "INCOME" ? "pemasukan" : "pengeluaran"} baru`}
            </DialogTitle>
            <DialogDescription>Nama harus unik di tingkat yang sama.</DialogDescription>
          </DialogHeader>
          <form
            id="category-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
            className="space-y-1.5"
          >
            <Label htmlFor="cat-name">Nama</Label>
            <Input id="cat-name" value={name} maxLength={100} autoFocus onChange={(e) => setName(e.target.value)} />
          </form>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditor(null)} disabled={saving}>
              Batal
            </Button>
            <Button type="submit" form="category-form" disabled={saving || !name.trim()}>
              {saving ? "Menyimpan…" : "Simpan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
