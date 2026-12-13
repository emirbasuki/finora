import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { DEFAULT_CATEGORIES } from "@/server/modules/categories/default-categories";

type Client = PrismaClient | Prisma.TransactionClient;

/**
 * Menyiapkan data awal user baru: profil dan kategori bawaan.
 * Idempoten (aman dipanggil berulang): dipakai saat registrasi dan oleh seed.
 * Sengaja tanpa "server-only" agar bisa diimpor oleh prisma/seed.ts.
 */
export async function initializeUserData(client: Client, userId: string): Promise<void> {
  await client.userProfile.upsert({
    where: { userId },
    update: {},
    create: { userId },
  });
  await ensureDefaultCategories(client, userId);
}

async function ensureDefaultCategories(client: Client, userId: string) {
  const findOrCreate = async (data: Prisma.CategoryUncheckedCreateInput) => {
    // Kategori bersistem dicari lewat systemKey agar perubahan nama bawaan ikut terbawa.
    if (data.systemKey) {
      const bySystemKey = await client.category.findUnique({
        where: { userId_systemKey: { userId, systemKey: data.systemKey } },
      });
      if (bySystemKey) {
        return bySystemKey.name === data.name
          ? bySystemKey
          : client.category.update({ where: { id: bySystemKey.id }, data: { name: data.name, icon: data.icon } });
      }
    }
    const existing = await client.category.findFirst({
      where: { userId, parentId: data.parentId ?? null, name: { equals: data.name, mode: "insensitive" } },
    });
    return existing ?? client.category.create({ data });
  };

  let sortOrder = 0;
  for (const cat of DEFAULT_CATEGORIES) {
    const parent = await findOrCreate({
      userId,
      name: cat.name,
      kind: cat.kind,
      icon: cat.icon,
      systemKey: cat.systemKey ?? null,
      sortOrder: sortOrder++,
    });
    let childOrder = 0;
    for (const child of cat.children ?? []) {
      await findOrCreate({
        userId,
        parentId: parent.id,
        name: child.name,
        kind: cat.kind,
        icon: child.icon,
        sortOrder: childOrder++,
      });
    }
  }
}
