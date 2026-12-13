"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/shared/form-field";
import { authClient, authErrorMessage } from "@/lib/auth-client";
import { safeNextPath } from "@/lib/safe-redirect";

const schema = z.object({
  email: z.email("Email tidak valid").trim(),
  password: z.string().min(1, "Password wajib diisi"),
});
type Values = z.infer<typeof schema>;

export function LoginForm({ allowRegistration }: { allowRegistration: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema) });

  async function onSubmit(values: Values) {
    setFormError(null);
    const { error } = await authClient.signIn.email({ ...values, rememberMe: true });
    if (error) {
      setFormError(authErrorMessage(error));
      return;
    }
    router.replace(safeNextPath(searchParams.get("next")));
    router.refresh();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Masuk</CardTitle>
        <CardDescription>Masuk untuk mengelola keuanganmu.</CardDescription>
      </CardHeader>
      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <CardContent className="space-y-4">
          {formError ? (
            <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {formError}
            </p>
          ) : null}
          <FormField id="email" label="Email" error={errors.email?.message}>
            {(field) => <Input {...field} type="email" autoComplete="email" autoFocus {...register("email")} />}
          </FormField>
          <FormField id="password" label="Password" error={errors.password?.message}>
            {(field) => <Input {...field} type="password" autoComplete="current-password" {...register("password")} />}
          </FormField>
        </CardContent>
        <CardFooter className="mt-2 flex flex-col gap-3">
          <Button type="submit" className="w-full" disabled={isSubmitting}>
            {isSubmitting ? "Memproses…" : "Masuk"}
          </Button>
          {allowRegistration ? (
            <p className="text-sm text-muted-foreground">
              Belum punya akun?{" "}
              <Link href="/register" className="font-medium text-foreground underline-offset-4 hover:underline">
                Daftar
              </Link>
            </p>
          ) : null}
        </CardFooter>
      </form>
    </Card>
  );
}
