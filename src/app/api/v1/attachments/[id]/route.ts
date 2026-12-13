import { noContent, parseIdParam, withApi } from "@/server/lib/api-handler";
import { deleteAttachment, readAttachment } from "@/server/modules/attachments/attachments.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

/** Unduh/tampilkan lampiran. Jenis file sudah diverifikasi saat unggah (magic bytes). */
export const GET = withApi<Params>(async ({ req, params, principal }) => {
  const { attachment, bytes } = await readAttachment(principal.userId, parseIdParam(params.id, "Lampiran"));
  // PDF bisa berisi skrip: selalu diunduh, tidak dibuka di origin aplikasi.
  const download = req.nextUrl.searchParams.get("download") === "1" || attachment.mimeType === "application/pdf";
  return new Response(bytes as BodyInit, {
    headers: {
      "content-type": attachment.mimeType,
      "content-length": String(bytes.byteLength),
      "content-disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`,
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
      "content-security-policy": "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      "cache-control": "private, no-store",
    },
  });
});

export const DELETE = withApi<Params>(async ({ params, principal }) => {
  await deleteAttachment(principal.userId, parseIdParam(params.id, "Lampiran"));
  return noContent();
});
