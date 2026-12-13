import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { Errors } from "@/server/lib/errors";
import { writeAudit } from "@/server/modules/audit/audit";
import type { CreateCategoryInput, UpdateCategoryInput } from "./categories.schema";

type Kind = "INCOME" | "EXPENSE";

export type CategoryView = {
  id: string;
  parentId: string | null;
  name: string;
  kind: Kind;
  icon: string | null;
  color: string | null;
  systemKey: string | null;
  sortOrder: number;
  archivedAt: Date | null;
};

/** Kategori induk beserta subkategorinya. */
export type CategoryNode = CategoryView & { children: CategoryView[] };

const select = {
  id: true,
  parentId: true,
  name: true,
  kind: true,
  icon: true,
  color: true,
  systemKey: true,
  sortOrder: true,
  archivedAt: true,
} as const;

export async function listCategories(
  userId: string,
  opts: { kind?: Kind; includeArchived?: boolean } = {},
): Promise<CategoryNode[]> {
  const rows = await db.category.findMany({
    where: {
      userId,
      ...(opts.kind ? { kind: opts.kind } : {}),
      ...(opts.includeArchived ? {} : { archivedAt: null }),
    },
    select,
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });

  const parents = rows.filter((r) => !r.parentId);
  const byParent = new Map<string, CategoryView[]>();
  for (const r of rows) {
    if (!r.parentId) continue;
    const list = byParent.get(r.parentId) ?? [];
    list.push(r);
    byParent.set(r.parentId, list);
  }
  return parents.map((p) => ({ ...p, children: byParent.get(p.id) ?? [] }));
}

/** Pastikan kategori milik user, aktif, dan jenisnya sesuai. Dipakai modul transaksi. */
export async function requireCategory(
  client: Prisma.TransactionClient | typeof db,
  userId: string,
  categoryId: string,
  kind: Kind,
  opts: { allowArchived?: boolean } = {},
) {
  const category = await client.category.findFirst({
    where: { id: categoryId, userId },
    select: { id: true, name: true, kind: true, archivedAt: true },
  });
  if (!category) throw Errors.notFound("Kategori");
  if (category.kind !== kind) {
    throw Errors.validation(
      `Kategori "${category.name}" adalah kategori ${category.kind === "INCOME" ? "pemasukan" : "pengeluaran"}.`,
    );
  }
  if (category.archivedAt && !opts.allowArchived) {
    throw Errors.validation(`Kategori "${category.name}" sudah diarsipkan.`);
  }
  return category;
}

/** Kategori bersistem (mis. BANK_FEE untuk biaya transfer). */
export async function requireSystemCategory(
  client: Prisma.TransactionClient | typeof db,
  userId: string,
  systemKey: string,
) {
  const category = await client.category.findUnique({
    where: { userId_systemKey: { userId, systemKey } },
    select: { id: true, kind: true },
  });
  if (!category) throw Errors.notFound(`Kategori sistem ${systemKey}`);
  return category;
}

/** id kategori + semua subkategorinya (untuk filter transaksi & budget). */
export async function categoryWithDescendants(userId: string, categoryId: string): Promise<string[]> {
  const children = await db.category.findMany({
    where: { userId, parentId: categoryId },
    select: { id: true },
  });
  return [categoryId, ...children.map((c) => c.id)];
}

export async function createCategory(userId: string, input: CreateCategoryInput): Promise<CategoryView> {
  return db.$transaction(async (tx) => {
    let kind: Kind = input.kind;
    if (input.parentId) {
      const parent = await tx.category.findFirst({
        where: { id: input.parentId, userId },
        select: { id: true, kind: true, parentId: true, archivedAt: true },
      });
      if (!parent) throw Errors.notFound("Kategori induk");
      if (parent.parentId) throw Errors.validation("Subkategori hanya boleh satu tingkat.");
      if (parent.archivedAt) throw Errors.validation("Kategori induk sudah diarsipkan.");
      kind = parent.kind;
    }
    const last = await tx.category.aggregate({
      where: { userId, parentId: input.parentId ?? null },
      _max: { sortOrder: true },
    });
    const created = await tx.category.create({
      data: {
        userId,
        name: input.name,
        kind,
        parentId: input.parentId ?? null,
        icon: input.icon,
        color: input.color,
        sortOrder: (last._max.sortOrder ?? -1) + 1,
      },
      select,
    });
    await writeAudit(tx, { userId, entityType: "category", entityId: created.id, action: "CREATE", after: created });
    return created;
  });
}

export async function updateCategory(
  userId: string,
  categoryId: string,
  input: UpdateCategoryInput,
): Promise<CategoryView> {
  return db.$transaction(async (tx) => {
    const before = await tx.category.findFirst({ where: { id: categoryId, userId }, select });
    if (!before) throw Errors.notFound("Kategori");
    const after = await tx.category.update({ where: { id: categoryId }, data: input, select });
    await writeAudit(tx, { userId, entityType: "category", entityId: categoryId, action: "UPDATE", before, after });
    return after;
  });
}

export async function setCategoryArchived(userId: string, categoryId: string, archived: boolean): Promise<void> {
  await db.$transaction(async (tx) => {
    const category = await tx.category.findFirst({ where: { id: categoryId, userId }, select });
    if (!category) throw Errors.notFound("Kategori");
    if (archived && category.systemKey) {
      throw Errors.validation("Kategori sistem dipakai otomatis oleh aplikasi dan tidak bisa diarsipkan.");
    }
    if (!archived && category.parentId) {
      const parent = await tx.category.findFirst({ where: { id: category.parentId, userId }, select: { archivedAt: true } });
      if (parent?.archivedAt) throw Errors.validation("Aktifkan kategori induknya terlebih dahulu.");
    }
    const now = archived ? new Date() : null;
    // Mengarsipkan induk ikut mengarsipkan subkategorinya (dan sebaliknya saat diaktifkan).
    await tx.category.updateMany({
      where: { userId, OR: [{ id: categoryId }, ...(category.parentId ? [] : [{ parentId: categoryId }])] },
      data: { archivedAt: now },
    });
    await writeAudit(tx, {
      userId,
      entityType: "category",
      entityId: categoryId,
      action: archived ? "DELETE" : "RESTORE",
      after: { archived },
    });
  });
}

/** Hapus permanen hanya bila belum pernah dipakai; selain itu arsipkan. */
export async function deleteCategory(userId: string, categoryId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const category = await tx.category.findFirst({ where: { id: categoryId, userId }, select });
    if (!category) throw Errors.notFound("Kategori");
    if (category.systemKey) throw Errors.validation("Kategori sistem tidak bisa dihapus.");

    // Berurutan: query paralel di satu koneksi transaksi tidak didukung driver pg.
    const children = await tx.category.count({ where: { userId, parentId: categoryId } });
    const entries = await tx.transactionEntry.count({ where: { userId, categoryId } });
    const budgets = await tx.budgetCategory.count({ where: { categoryId } });
    const recurring = await tx.recurringTransaction.count({ where: { userId, categoryId } });
    if (children > 0) throw Errors.conflict("Hapus atau pindahkan subkategorinya terlebih dahulu.");
    if (entries + budgets + recurring > 0) {
      throw Errors.conflict("Kategori sudah dipakai transaksi atau budget. Arsipkan kategori ini alih-alih menghapusnya.");
    }
    await tx.category.delete({ where: { id: categoryId } });
    await writeAudit(tx, { userId, entityType: "category", entityId: categoryId, action: "DELETE", before: category });
  });
}
