import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { resolve, extname, basename, sep } from "node:path";
import { fileURLToPath } from "node:url";

const patterns = [
  ["private-key", /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g],
  ["github-token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/g],
  ["paddle-api-key", /\bpdl_(?:live|sdbx)_apikey_[A-Za-z0-9_-]{24,}\b/g],
  ["npm-token", /\bnpm_[A-Za-z0-9]{36,}\b/g],
  ["aws-access-key-id", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
];
const textExtensions = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".yaml",
  ".yml",
  ".md",
  ".toml",
  ".sh",
  ".html",
  ".css",
  ".txt",
  ".npmrc",
  ".example",
]);

export function forbiddenSecretFile(path) {
  const name = basename(path);
  return (
    name === ".env" ||
    (name.startsWith(".env.") && name !== ".env.example") ||
    /\.(?:pem|p12|pfx|key)$/.test(name) ||
    /^(?:id_rsa|id_ed25519|credentials)$/.test(name)
  );
}

/** Return labels and locations only; never return or print the matched credential. */
export function scanText(text) {
  const findings = [];
  for (const [kind, pattern] of patterns) {
    for (const match of text.matchAll(new RegExp(pattern.source, pattern.flags)))
      findings.push({ kind, line: text.slice(0, match.index).split("\n").length });
  }
  return findings;
}

export function scanRepository(root) {
  const run = (args) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
      .split("\0")
      .filter(Boolean);
  const files = new Set([
    ...run(["ls-files", "-z"]),
    ...run(["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  const findings = [];
  let scanned = 0,
    skipped = 0;
  for (const file of files) {
    const path = resolve(root, file);
    if (!path.startsWith(resolve(root) + sep)) throw new Error("Invalid source path");
    if (forbiddenSecretFile(file)) {
      findings.push({ file, kind: "forbidden-secret-file", line: 1 });
      continue;
    }
    let stat;
    try {
      stat = lstatSync(path);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    // Never follow a repository-controlled symlink into the developer/runner's filesystem.
    if (!stat.isFile() || (!textExtensions.has(extname(file)) && basename(file) !== ".npmrc")) {
      skipped++;
      continue;
    }
    scanned++;
    for (const finding of scanText(readFileSync(path, "utf8"))) findings.push({ file, ...finding });
  }
  return { findings, scanned, skipped };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const result = scanRepository(process.cwd());
  for (const finding of result.findings) console.error(JSON.stringify(finding));
  console.log(
    JSON.stringify({
      check: "source-secret-patterns",
      scanned: result.scanned,
      skipped: result.skipped,
      findings: result.findings.length,
      scope: "current tracked/untracked source only; not history or all secret formats",
    }),
  );
  if (result.findings.length) process.exitCode = 1;
}
