import type { Metadata } from "next";
import { requireUser } from "@/server/auth/session";
import { listCategories } from "@/server/modules/categories/categories.service";
import { CategoriesView } from "./categories-view";

export const metadata: Metadata = { title: "Kategori" };

export default async function CategoriesPage() {
  const user = await requireUser();
  const categories = await listCategories(user.id, { includeArchived: true });
  return <CategoriesView categories={categories} />;
}
