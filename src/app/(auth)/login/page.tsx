import type { Metadata } from "next";
import { Suspense } from "react";
import { env } from "@/server/env";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Masuk" };

export default function LoginPage() {
  // Suspense: LoginForm membaca ?next= lewat useSearchParams.
  return (
    <Suspense>
      <LoginForm allowRegistration={env().ALLOW_REGISTRATION} />
    </Suspense>
  );
}
