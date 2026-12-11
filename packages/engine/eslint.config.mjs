import { defineConfig } from "eslint/config";
import nextTs from "eslint-config-next/typescript";

// The engine is framework-free TypeScript: TypeScript rules only (no React/Next rules).
export default defineConfig([...nextTs]);
