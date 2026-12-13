import { ok, parseIdParam, withApi } from "@/server/lib/api-handler";
import { setAccountArchived } from "@/server/modules/accounts/accounts.service";

export const dynamic = "force-dynamic";

type Params = { id: string };

/** Arsipkan akun (disembunyikan dari pilihan; riwayat & saldo tetap ada). */
export const POST = withApi<Params>(async ({ params, principal }) =>
  ok(await setAccountArchived(principal.userId, parseIdParam(params.id, "Akun"), true)),
);

/** Aktifkan kembali akun yang diarsipkan. */
export const DELETE = withApi<Params>(async ({ params, principal }) =>
  ok(await setAccountArchived(principal.userId, parseIdParam(params.id, "Akun"), false)),
);
