import "server-only";
import { db } from "@/server/db";
import { initializeUserData } from "./initialize-user";
import type { UpdateProfileInput } from "./profile.schema";

export type ProfileView = {
  id: string;
  name: string;
  email: string;
  baseCurrency: string;
  timezone: string;
  locale: string;
  emergencyFundTargetMonths: number;
  budgetAlertThresholdPct: number;
};

export async function getProfile(userId: string): Promise<ProfileView> {
  let user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, name: true, email: true, profile: true },
  });
  if (!user.profile) {
    await initializeUserData(db, userId);
    user = await db.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, name: true, email: true, profile: true },
    });
  }
  const p = user.profile!;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    baseCurrency: p.baseCurrency,
    timezone: p.timezone,
    locale: p.locale,
    emergencyFundTargetMonths: p.emergencyFundTargetMonths,
    budgetAlertThresholdPct: p.budgetAlertThresholdPct,
  };
}

export async function updateProfile(userId: string, input: UpdateProfileInput): Promise<ProfileView> {
  const { name, ...profileFields } = input;
  await db.$transaction(async (tx) => {
    if (name !== undefined) await tx.user.update({ where: { id: userId }, data: { name } });
    if (Object.keys(profileFields).length > 0) {
      await tx.userProfile.upsert({
        where: { userId },
        update: profileFields,
        create: { userId, ...profileFields },
      });
    }
  });
  return getProfile(userId);
}
