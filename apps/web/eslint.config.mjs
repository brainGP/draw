import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

/*
 * Stored canvas state (canvasdocs, canvasupdates) is written only by lib/sync/canvas-store.ts
 * (layer limits, stage C2). These rules keep other code away from it; the runtime guard
 * (lib/sync/canvas-write-guard.ts) and command monitoring in tests cover what lint can't see
 * (aliases, names built at runtime, the mongo shell).
 */
const canvasModels = {
  paths: [
    {
      name: "@/models/CanvasDoc",
      message: "Canvas state goes through lib/sync/canvas-store.ts.",
    },
    {
      name: "@/models/CanvasUpdate",
      message: "Canvas state goes through lib/sync/canvas-store.ts.",
    },
    {
      name: "@/lib/sync/canvas-write-guard",
      message: "Only the canvas store and the canvas models open canvas write contexts.",
    },
  ],
  patterns: [
    {
      group: ["**/models/CanvasDoc", "**/models/CanvasUpdate", "**/sync/canvas-write-guard"],
      message: "Canvas state goes through lib/sync/canvas-store.ts.",
    },
  ],
};

const rawCanvasCollection = [
  {
    selector:
      "CallExpression[callee.property.name='collection'][arguments.0.value=/^canvas(docs|updates)$/]",
    message: "Raw access to canvas collections: use lib/sync/canvas-store.ts.",
  },
  {
    selector: "MemberExpression[object.name=/^Canvas(Doc|Update)$/][property.name='collection']",
    message: "Raw access to canvas collections: use lib/sync/canvas-store.ts.",
  },
];

// A collection named at runtime could be a canvas collection.
const dynamicCollection = {
  selector: "CallExpression[callee.property.name='collection'][arguments.0.type='Identifier']",
  message: "Collections are named literally here, so canvas collections can be told apart.",
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["**/*.{js,mjs,cjs,ts,tsx}"],
    ignores: [
      "lib/sync/canvas-store.ts",
      "models/CanvasDoc.ts",
      "models/CanvasUpdate.ts",
      "test/**",
    ],
    rules: { "no-restricted-imports": ["error", canvasModels] },
  },
  {
    files: ["lib/**/*.{ts,tsx}", "app/**/*.{ts,tsx}"],
    ignores: ["lib/sync/canvas-store.ts"],
    rules: { "no-restricted-syntax": ["error", ...rawCanvasCollection, dynamicCollection] },
  },
  {
    files: ["scripts/**/*.{js,mjs,ts}"],
    // Read-only storage report, reviewed in C2: it only counts and measures.
    ignores: ["scripts/db-storage.mjs"],
    rules: { "no-restricted-syntax": ["error", ...rawCanvasCollection] },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
