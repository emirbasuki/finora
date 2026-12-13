import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/server/auth/auth";
import { db } from "@/server/db";
import { initializeUserData } from "@/server/modules/users/initialize-user";

export type CurrentUser = { id: string; name: string; email: string };

/** Sesi lengkap untuk Server Component. Di-cache per request. */
export const getAuthSession = cache(async () => auth.api.getSession({ headers: await headers() }));

/** User yang sedang login, atau null. */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const session = await getAuthSession();
  if (!session) return null;
  const { id, name, email } = session.user;
  return { id, name, email };
});

/**
 * Wajib login untuk halaman. Ini pemeriksaan yang sesungguhnya; proxy.ts hanya
 * pengalihan cepat berdasarkan keberadaan cookie.
 *
 * ATURAN: setiap page / loader data di (app) WAJIB memanggil requireUser() sendiri dan
 * memakai user.id darinya. Layout tidak dirender ulang saat navigasi client-side,
 * jadi pemeriksaan di layout saja tidak cukup untuk melindungi data.
 */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  await ensureUserInitialized(user.id);
  return user;
}

/** Jaring pengaman bila hook registrasi gagal menyiapkan profil & kategori. */
const ensureUserInitialized = cache(async (userId: string) => {
  const profile = await db.userProfile.findUnique({ where: { userId }, select: { id: true } });
  if (!profile) await initializeUserData(db, userId);
});
