"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/shared/form-field";
import { authClient, authErrorMessage } from "@/lib/auth-client";

function buildSchema(minLength: number, maxLength: number) {
  return z
    .object({
      name: z.string().trim().min(1, "Nama wajib diisi").max(80, "Nama maksimal 80 karakter"),
      email: z.email("Email tidak valid").trim(),
      password: z
        .string()
        .min(minLength, `Password minimal ${minLength} karakter`)
        .max(maxLength, `Password maksimal ${maxLength} karakter`),
      confirmPassword: z.string(),
    })
    .refine((v) => v.password === v.confirmPassword, {
      path: ["confirmPassword"],
      message: "Konfirmasi password tidak sama",
    });
}

type Values = z.infer<ReturnType<typeof buildSchema>>;

export function RegisterForm({ minLength, maxLength }: { minLength: number; maxLength: number }) {
  const router = useRouter();
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(buildSchema(minLength, maxLength)) });

  async function onSubmit({ name, email, password }: Values) {
    setFormError(null);
    const { error } = await authClient.signUp.email({ name, email, password });
    if (error) {
      setFormError(authErrorMessage(error));
      return;
    }
    router.replace("/dashboard");
    router.refresh();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Buat akun</CardTitle>
        <CardDescription>Kategori bawaan langsung disiapkan setelah mendaftar.</CardDescription>
      </CardHeader>
      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <CardContent className="space-y-4">
          {formError ? (
            <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {formError}
            </p>
          ) : null}
          <FormField id="name" label="Nama" error={errors.name?.message}>
            {(field) => <Input {...field} autoComplete="name" autoFocus {...register("name")} />}
          </FormField>
          <FormField id="email" label="Email" error={errors.email?.message}>
            {(field) => <Input {...field} type="email" autoComplete="email" {...register("email")} />}
          </FormField>
          <FormField
            id="password"
            label="Password"
            error={errors.password?.message}
            hint={`Minimal ${minLength} karakter. Gunakan kalimat sandi yang mudah diingat.`}
          >
            {(field) => <Input {...field} type="password" autoComplete="new-password" {...register("password")} />}
          </FormField>
          <FormField id="confirmPassword" label="Ulangi password" error={errors.confirmPassword?.message}>
            {(field) => (
              <Input {...field} type="password" autoComplete="new-password" {...register("confirmPassword")} />
            )}
          </FormField>
        </CardContent>
        <CardFooter className="mt-2 flex flex-col gap-3">
          <Button type="submit" className="w-full" disabled={isSubmitting}>
            {isSubmitting ? "Memproses…" : "Daftar"}
          </Button>
          <p className="text-sm text-muted-foreground">
            Sudah punya akun?{" "}
            <Link href="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
              Masuk
            </Link>
          </p>
        </CardFooter>
      </form>
    </Card>
  );
}
