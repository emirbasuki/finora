import { created, ok, parseJson, parseQuery, withApi } from "@/server/lib/api-handler";
import { createCategorySchema, listCategoriesQuery } from "@/server/modules/categories/categories.schema";
import { createCategory, listCategories } from "@/server/modules/categories/categories.service";

export const dynamic = "force-dynamic";

/** Pohon kategori (induk + subkategori). Token butuh scope transactions:read. */
export const GET = withApi(
  async ({ req, principal }) => {
    const query = parseQuery(req, listCategoriesQuery);
    return ok(await listCategories(principal.userId, query));
  },
  { auth: "session-or-token", scopes: ["transactions:read"] },
);

export const POST = withApi(async ({ req, principal }) => {
  const input = await parseJson(req, createCategorySchema);
  return created(await createCategory(principal.userId, input));
});
