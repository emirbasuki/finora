import type { MetadataRoute } from "next";

/**
 * Web app manifest (disajikan di /manifest.webmanifest, publik: dikecualikan di src/proxy.ts).
 * Membuat Finora bisa dipasang ke layar utama HP dan terbuka layar penuh tanpa bilah browser.
 * Ikon ada di public/icons (sumber vektor: public/icons/icon.svg).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Finora",
    short_name: "Finora",
    description: "Kelola keuangan pribadi: transaksi, budget, tabungan, investasi.",
    lang: "id",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
