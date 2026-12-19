import { test } from "node:test";
import assert from "node:assert/strict";
import { forbiddenSecretFile, scanText } from "./security-source-check.mjs";

test("detects representative credentials without exposing their values", () => {
  const token = "ghp_" + "a".repeat(36);
  assert.deepEqual(scanText(`ordinary line\n${token}`), [{ kind: "github-token", line: 2 }]);
  assert.ok(!JSON.stringify(scanText(token)).includes(token));
  assert.equal(scanText("pdl_live_apikey_" + "a".repeat(40))[0].kind, "paddle-api-key");
  assert.equal(scanText("-----BEGIN " + "PRIVATE KEY-----")[0].kind, "private-key");
});
test("allows placeholders and configuration variable names but rejects credential files", () => {
  assert.deepEqual(scanText("PADDLE_API_KEY=replace-me; ADMIN_USER_IDS="), []);
  assert.equal(forbiddenSecretFile("apps/web/.env.local"), true);
  assert.equal(forbiddenSecretFile("service.pem"), true);
  assert.equal(forbiddenSecretFile("apps/web/.env.example"), false);
});
