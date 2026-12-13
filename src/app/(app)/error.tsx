"use client";

import { useEffect } from "react";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/shared/empty-state";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <EmptyState
      icon={TriangleAlert}
      title="Halaman gagal dimuat"
      description={`Terjadi kesalahan. Coba lagi; jika berulang, sebutkan kode ${error.digest ?? "-"} saat melapor.`}
      action={<Button onClick={reset}>Coba lagi</Button>}
    />
  );
}
