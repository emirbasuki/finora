import { noContent, parseIdParam, withApi } from "@/server/lib/api-handler";
import { setCategoryArchived } from "@/server/modules/categories/categories.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

export const POST = withApi<Params>(async ({ params, principal }) => {
  await setCategoryArchived(principal.userId, parseIdParam(params.id, "Kategori"), true);
  return noContent();
});

export const DELETE = withApi<Params>(async ({ params, principal }) => {
  await setCategoryArchived(principal.userId, parseIdParam(params.id, "Kategori"), false);
  return noContent();
});
