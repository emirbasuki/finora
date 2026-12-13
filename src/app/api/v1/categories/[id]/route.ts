import { noContent, ok, parseIdParam, parseJson, withApi } from "@/server/lib/api-handler";
import { updateCategorySchema } from "@/server/modules/categories/categories.schema";
import { deleteCategory, updateCategory } from "@/server/modules/categories/categories.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

export const PATCH = withApi<Params>(async ({ req, params, principal }) => {
  const id = parseIdParam(params.id, "Kategori");
  const input = await parseJson(req, updateCategorySchema);
  return ok(await updateCategory(principal.userId, id, input));
});

/** Hapus permanen (hanya kategori yang belum dipakai). Yang sudah dipakai: POST /archive. */
export const DELETE = withApi<Params>(async ({ params, principal }) => {
  await deleteCategory(principal.userId, parseIdParam(params.id, "Kategori"));
  return noContent();
});
