/** Akun yang bisa dipilih di form utang/pembayaran (data minimal untuk klien). */
export type DebtAccount = { id: string; name: string; currency: string; type: string; archived: boolean };

/** Akun liabilitas tidak boleh jadi akun pencairan (liabilitas terhitung dobel). */
export const LIABILITY_ACCOUNT_TYPES = ["CREDIT_CARD", "PAYLATER"];
