import { cn } from "@/lib/utils";

type Props = {
  /** 0..1 (boleh > 1; batang berhenti di 100%). */
  ratio: number;
  /** Nama yang dibacakan pembaca layar, mis. "Budget Kebutuhan bulanan". */
  label: string;
  /** Ringkasan tertulis (persen + status) untuk pembaca layar; warna saja tidak cukup. */
  valueText: string;
  tone?: "ok" | "warn" | "danger" | "success";
  className?: string;
};

const TONES = {
  ok: "bg-primary",
  warn: "bg-amber-500",
  danger: "bg-red-600",
  success: "bg-emerald-600",
} as const;

/** Bar progres aksesibel (role="progressbar"). Pasangkan selalu dengan teks persen/status yang terlihat. */
export function ProgressBar({ ratio, label, valueText, tone = "ok", className }: Props) {
  const safe = Number.isFinite(ratio) ? ratio : 0;
  const pct = Math.min(100, Math.max(0, Math.round(safe * 100)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-valuetext={valueText}
      className={cn("h-2 w-full overflow-hidden rounded-full bg-muted", className)}
    >
      <div className={cn("h-full rounded-full transition-[width]", TONES[tone])} style={{ width: `${pct}%` }} />
    </div>
  );
}
