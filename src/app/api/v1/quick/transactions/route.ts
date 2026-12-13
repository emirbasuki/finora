import { created, ok, parseJson, withApi } from "@/server/lib/api-handler";
import { quickTransactionSchema } from "@/server/modules/quick/quick.schema";
import { quickCapture } from "@/server/modules/quick/quick.service";

export const dynamic = "force-dynamic";

/**
 * Quick capture untuk iOS Shortcut (Back Tap). Contoh body:
 * { "type": "pengeluaran", "amount": "35.000", "account": "GoPay", "category": "Makanan & Minuman / Makan di Luar" }
 * Lihat docs/04-ios-shortcut.md.
 */
export const POST = withApi(
  async ({ req, principal }) => {
    const input = await parseJson(req, quickTransactionSchema);
    const result = await quickCapture(principal.userId, input);
    return result.replayed ? ok(result) : created(result);
  },
  { auth: "session-or-token", scopes: ["transactions:write"] },
);
