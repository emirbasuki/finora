"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/shared/form-field";
import { authClient, authErrorMessage } from "@/lib/auth-client";
import { useRouter } from "next/navigation";

function buildSchema(minLength: number, maxLength: number) {
  return z
    .object({
      currentPassword: z.string().min(1, "Password saat ini wajib diisi"),
      newPassword: z
        .string()
        .min(minLength, `Minimal ${minLength} karakter`)
        .max(maxLength, `Maksimal ${maxLength} karakter`),
      confirmPassword: z.string(),
    })
    .refine((v) => v.newPassword === v.confirmPassword, {
      path: ["confirmPassword"],
      message: "Konfirmasi password tidak sama",
    })
    .refine((v) => v.newPassword !== v.currentPassword, {
      path: ["newPassword"],
      message: "Password baru harus berbeda dari yang lama",
    });
}
type Values = z.infer<ReturnType<typeof buildSchema>>;

export function PasswordForm({ minLength, maxLength }: { minLength: number; maxLength: number }) {
  const router = useRouter();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(buildSchema(minLength, maxLength)) });

  async function onSubmit(values: Values) {
    const { error } = await authClient.changePassword({
      currentPassword: values.currentPassword,
      newPassword: values.newPassword,
      revokeOtherSessions: true,
    });
    if (error) {
      toast.error(authErrorMessage(error));
      return;
    }
    reset();
    toast.success("Password diganti. Sesi di perangkat lain sudah dikeluarkan.");
    router.refresh();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Ganti password</CardTitle>
        <CardDescription>Setelah diganti, semua perangkat lain otomatis keluar.</CardDescription>
      </CardHeader>
      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <FormField id="pw-current" label="Password saat ini" error={errors.currentPassword?.message}>
            {(field) => (
              <Input {...field} type="password" autoComplete="current-password" {...register("currentPassword")} />
            )}
          </FormField>
          <FormField id="pw-new" label="Password baru" error={errors.newPassword?.message}>
            {(field) => <Input {...field} type="password" autoComplete="new-password" {...register("newPassword")} />}
          </FormField>
          <FormField id="pw-confirm" label="Ulangi password baru" error={errors.confirmPassword?.message}>
            {(field) => (
              <Input {...field} type="password" autoComplete="new-password" {...register("confirmPassword")} />
            )}
          </FormField>
        </CardContent>
        <CardFooter className="mt-4 justify-end">
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? "Memproses…" : "Ganti password"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
