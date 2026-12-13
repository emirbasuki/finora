import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/shared/page-header";
import { getAuthSession, requireUser } from "@/server/auth/session";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/server/auth/auth";
import { listApiTokens } from "@/server/modules/api-tokens/api-tokens.service";
import { getProfile } from "@/server/modules/users/profile.service";
import { listSessions } from "@/server/modules/users/sessions.service";
import { ApiTokensCard } from "./api-tokens-card";
import { PasswordForm } from "./password-form";
import { ProfileForm } from "./profile-form";
import { SessionsCard } from "./sessions-card";

export const metadata: Metadata = { title: "Pengaturan" };

export default async function SettingsPage() {
  const user = await requireUser();
  const session = await getAuthSession();
  if (!session) redirect("/login");

  const [profile, sessions, tokens] = await Promise.all([
    getProfile(user.id),
    listSessions(user.id, session.session.id),
    listApiTokens(user.id),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader title="Pengaturan" description="Profil, keamanan akun, dan token untuk iOS Shortcut / Excel." />
      <ProfileForm profile={profile} />
      <PasswordForm minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} />
      <SessionsCard sessions={sessions} />
      <ApiTokensCard tokens={tokens} />
    </div>
  );
}
