import { created, ok, parseFileUpload, parseIdParam, withApi } from "@/server/lib/api-handler";
import {
  addAttachment,
  listAttachments,
  MAX_ATTACHMENT_BYTES,
} from "@/server/modules/attachments/attachments.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

export const GET = withApi<Params>(async ({ params, principal }) =>
  ok(await listAttachments(principal.userId, parseIdParam(params.id, "Transaksi"))),
);

/** Unggah struk (multipart, field "file"; JPG/PNG/WEBP/HEIC/PDF, maks. 4 MB; batas body fungsi Vercel 4,5 MB). */
export const POST = withApi<Params>(
  async ({ req, params, principal }) => {
    const id = parseIdParam(params.id, "Transaksi");
    const file = await parseFileUpload(req, MAX_ATTACHMENT_BYTES);
    return created(await addAttachment(principal.userId, id, file));
  },
  { auth: "session-or-token", scopes: ["transactions:write"] },
);
