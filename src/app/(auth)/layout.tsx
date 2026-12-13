import { redirect } from "next/navigation";
import { CircleDollarSign } from "lucide-react";
import { getCurrentUser } from "@/server/auth/session";

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  if (await getCurrentUser()) redirect("/dashboard");

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-muted/40 p-4">
      <div className="flex items-center gap-2 text-lg font-semibold">
        <div className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <CircleDollarSign className="size-4" />
        </div>
        Finora
      </div>
      <div className="w-full max-w-sm">{children}</div>
    </main>
  );
}
