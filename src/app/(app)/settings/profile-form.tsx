"use client";

import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/shared/form-field";
import { apiFetch } from "@/lib/api-client";

const schema = z.object({
  name: z.string().trim().min(1, "Nama wajib diisi").max(80, "Nama maksimal 80 karakter"),
  emergencyFundTargetMonths: z.coerce.number<string>().int("Harus bilangan bulat").min(1, "Minimal 1").max(60, "Maksimal 60"),
  budgetAlertThresholdPct: z.coerce.number<string>().int("Harus bilangan bulat").min(1, "Minimal 1").max(100, "Maksimal 100"),
});
type FormInput = z.input<typeof schema>;
type FormOutput = z.output<typeof schema>;

type Props = {
  profile: {
    name: string;
    email: string;
    baseCurrency: string;
    timezone: string;
    emergencyFundTargetMonths: number;
    budgetAlertThresholdPct: number;
  };
};

export function ProfileForm({ profile }: Props) {
  const router = useRouter();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<FormInput, unknown, FormOutput>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: profile.name,
      emergencyFundTargetMonths: String(profile.emergencyFundTargetMonths),
      budgetAlertThresholdPct: String(profile.budgetAlertThresholdPct),
    },
  });

  async function onSubmit(values: FormOutput) {
    try {
      await apiFetch("/api/v1/profile", { method: "PATCH", body: values });
      toast.success("Profil disimpan.");
      reset({
        name: values.name,
        emergencyFundTargetMonths: String(values.emergencyFundTargetMonths),
        budgetAlertThresholdPct: String(values.budgetAlertThresholdPct),
      });
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan profil.");
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Profil</CardTitle>
        <CardDescription>
          {profile.email} · Mata uang dasar {profile.baseCurrency} · Zona waktu {profile.timezone}
        </CardDescription>
      </CardHeader>
      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <FormField id="profile-name" label="Nama" error={errors.name?.message}>
            {(field) => <Input {...field} autoComplete="name" {...register("name")} />}
          </FormField>
          <FormField
            id="profile-efm"
            label="Target dana darurat (bulan)"
            error={errors.emergencyFundTargetMonths?.message}
            hint="Dipakai metrik kesehatan keuangan."
          >
            {(field) => <Input {...field} inputMode="numeric" {...register("emergencyFundTargetMonths")} />}
          </FormField>
          <FormField
            id="profile-threshold"
            label="Peringatan budget (%)"
            error={errors.budgetAlertThresholdPct?.message}
            hint="Default ambang peringatan untuk budget baru."
          >
            {(field) => <Input {...field} inputMode="numeric" {...register("budgetAlertThresholdPct")} />}
          </FormField>
        </CardContent>
        <CardFooter className="mt-4 justify-end">
          <Button type="submit" disabled={isSubmitting || !isDirty}>
            {isSubmitting ? "Menyimpan…" : "Simpan"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
