import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/server/auth/auth";

/** Semua endpoint Better Auth: /api/auth/sign-in/email, /api/auth/sign-out, dst. */
export const { GET, POST } = toNextJsHandler(auth);
