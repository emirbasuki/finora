/** Label bucket grafik (tanggal YYYY-MM-DD awal bucket) dalam Bahasa Indonesia. */
export type BucketGranularity = "day" | "week" | "month";

export function bucketLabel(bucket: string, g: BucketGranularity, long = false): string {
  const d = new Date(`${bucket}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return bucket;
  if (g === "month") {
    return new Intl.DateTimeFormat("id-ID", { month: long ? "long" : "short", year: long ? "numeric" : "2-digit", timeZone: "UTC" }).format(d);
  }
  const text = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "UTC" }).format(d);
  return g === "week" ? (long ? `Minggu mulai ${text}` : text) : text;
}
