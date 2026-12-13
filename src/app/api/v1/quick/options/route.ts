import { ok, withApi } from "@/server/lib/api-handler";
import { quickOptions } from "@/server/modules/quick/quick.service";

export const dynamic = "force-dynamic";

/** Daftar nama akun & kategori untuk menu pilihan di iOS Shortcut. */
export const GET = withApi(async ({ principal }) => ok(await quickOptions(principal.userId)), {
  auth: "session-or-token",
  scopes: ["transactions:write"],
});
