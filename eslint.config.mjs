import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**", "out/**", "build/**", "coverage/**", "src/generated/**", "next-env.d.ts"]),
  {
    rules: {
      // Uang tidak boleh memakai float: paksa lewat helper money.ts.
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.name='parseFloat']",
          message: "Jangan pakai parseFloat untuk angka keuangan; gunakan money.ts (Decimal).",
        },
        {
          selector: "CallExpression[callee.object.name='Number'][callee.property.name='parseFloat']",
          message: "Jangan pakai Number.parseFloat untuk angka keuangan; gunakan money.ts (Decimal).",
        },
      ],
    },
  },
]);
