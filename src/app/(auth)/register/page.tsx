import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/server/auth/auth";
import { env } from "@/server/env";
import { RegisterForm } from "./register-form";

export const metadata: Metadata = { title: "Daftar" };

export default function RegisterPage() {
  if (!env().ALLOW_REGISTRATION) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">Pendaftaran ditutup</CardTitle>
          <CardDescription>Aplikasi ini tidak menerima akun baru.</CardDescription>
        </CardHeader>
        <CardFooter>
          <Button nativeButton={false} render={<Link href="/login" />} className="w-full">
            Ke halaman masuk
          </Button>
        </CardFooter>
      </Card>
    );
  }
  return <RegisterForm minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} />;
}
