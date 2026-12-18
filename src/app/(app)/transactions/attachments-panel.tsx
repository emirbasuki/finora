"use client";

import { useEffect, useRef, useState } from "react";
import { FileText, Paperclip, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ApiClientError, apiFetch } from "@/lib/api-client";

type Attachment = { id: string; fileName: string; mimeType: string; sizeBytes: number };

const MAX_BYTES = 4 * 1024 * 1024;

function formatSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Lampiran struk untuk satu transaksi: lihat, unggah, hapus. */
export function AttachmentsPanel({ transactionId }: { transactionId: string }) {
  const [items, setItems] = useState<Attachment[] | null>(null);
  const [version, setVersion] = useState(0);
  const [uploading, setUploading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const load = () => setVersion((v) => v + 1);

  useEffect(() => {
    let cancelled = false;
    apiFetch<Attachment[]>(`/api/v1/transactions/${transactionId}/attachments`)
      .then((data) => !cancelled && setItems(data))
      .catch(() => !cancelled && setItems([]));
    return () => {
      cancelled = true;
    };
  }, [transactionId, version]);

  async function upload(file: File) {
    if (file.size > MAX_BYTES) {
      toast.error("Ukuran lampiran maksimal 4 MB.");
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      // Bukan apiFetch: body multipart, browser yang mengisi boundary Content-Type.
      const res = await fetch(`/api/v1/transactions/${transactionId}/attachments`, {
        method: "POST",
        body: form,
        credentials: "same-origin",
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new ApiClientError(payload?.error?.message ?? "Gagal mengunggah lampiran.", res.status);
      }
      toast.success("Lampiran diunggah.");
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengunggah lampiran.");
    } finally {
      setUploading(false);
      if (input.current) input.current.value = "";
    }
  }

  async function remove(a: Attachment) {
    if (!window.confirm(`Hapus lampiran "${a.fileName}"?`)) return;
    try {
      await apiFetch(`/api/v1/attachments/${a.id}`, { method: "DELETE" });
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menghapus lampiran.");
    }
  }

  return (
    <section aria-labelledby="att-heading" className="space-y-2 border-t pt-4">
      <div className="flex items-center justify-between">
        <h3 id="att-heading" className="text-sm font-medium">
          Lampiran struk
        </h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => input.current?.click()}
          disabled={uploading || (items?.length ?? 0) >= 5}
        >
          <Paperclip /> {uploading ? "Mengunggah…" : "Tambah"}
        </Button>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,application/pdf"
          className="sr-only"
          aria-label="Pilih file lampiran"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
        />
      </div>
      {items === null ? (
        <p className="text-xs text-muted-foreground">Memuat…</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-muted-foreground">Belum ada lampiran. JPG, PNG, HEIC, atau PDF, maks. 4 MB.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {items.map((a) => (
            <li key={a.id} className="group relative overflow-hidden rounded-lg border">
              <a href={`/api/v1/attachments/${a.id}`} target="_blank" rel="noopener" className="block">
                {a.mimeType.startsWith("image/") && a.mimeType !== "image/heic" ? (
                  // eslint-disable-next-line @next/next/no-img-element -- file privat lewat API, bukan aset statis
                  <img src={`/api/v1/attachments/${a.id}`} alt={a.fileName} className="aspect-square w-full object-cover" />
                ) : (
                  <div className="flex aspect-square flex-col items-center justify-center gap-1 bg-muted p-2 text-center">
                    <FileText className="size-6 text-muted-foreground" aria-hidden />
                    <span className="line-clamp-2 text-xs break-all">{a.fileName}</span>
                  </div>
                )}
              </a>
              <div className="flex items-center justify-between gap-1 px-2 py-1 text-xs text-muted-foreground">
                <span>{formatSize(a.sizeBytes)}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Hapus lampiran ${a.fileName}`}
                  onClick={() => remove(a)}
                >
                  <Trash2 />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
