import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["app/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "**/models/CanvasDoc",
                "**/models/CanvasUpdate",
                "**/sync/canvas-store",
                "**/sync/canvas-write-guard",
                "**/billing/paddle/**",
                "**/maintenance/run",
                "**/users/delete-account",
              ],
              message:
                "Use the audited action boundary; no direct artwork or infrastructure mutations.",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.property.name=/^(insertOne|insertMany|updateOne|updateMany|findOneAndUpdate|findByIdAndUpdate|deleteOne|deleteMany|findOneAndDelete|bulkWrite|replaceOne|save)$/]",
          message:
            "No data mutations in the read-only admin. Auth session lifecycle stays in its adapter.",
        },
      ],
    },
  },
  {
    files: ["lib/admin/mutations.ts", "lib/admin/payment-actions.ts"],
    // Reviewed, transaction + audit boundary only; other admin modules remain read-only.
    rules: { "no-restricted-syntax": "off" },
  },
  globalIgnores([".next/**", "node_modules/**", "next-env.d.ts"]),
]);
