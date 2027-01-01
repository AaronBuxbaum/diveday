// Every source file under `src/`, `scripts/` and `e2e/` is valid UTF-8 with no NUL byte, no text file in the repository holds a live credential, and no reviewer's `*.review.test.*` outlives its review.
//
// @guard text
// @rule scripts

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SOURCE_ROOTS = ["src", "scripts", "e2e"];
const CREDENTIAL_ROOTS = [
  ...SOURCE_ROOTS,
  "docs",
  "config",
  "infra",
  ".github",
  ".claude",
  ".agents",
  "evals",
];
const SOURCE_EXTENSIONS = new Set([".css", ".js", ".jsx", ".mjs", ".ts", ".tsx"]);
const TEXT_EXTENSIONS = new Set([
  ...SOURCE_EXTENSIONS,
  ".md",
  ".json",
  ".yml",
  ".yaml",
  ".toml",
  ".txt",
  ".sh",
  ".sql",
]);
const NEVER_WALKED = new Set(["node_modules", ".next", "cdk.out", ".git"]);
const decoder = new TextDecoder("utf-8", { fatal: true });

/** @type {[string, RegExp][]} */
const CREDENTIALS = [
  ["a Stripe live key", /\b[sr]k_live_[0-9A-Za-z]{24,}/],
  ["an AWS access key id", /\bAKIA(?!IOSFODNN7EXAMPLE)[0-9A-Z]{16}\b/],
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["a GitHub token", /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})/],
  ["an Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["a Stripe webhook secret", /\bwhsec_[A-Za-z0-9]{24,}/],
  ["a Slack token", /\bxox[bp]-[0-9A-Za-z-]{20,}/],
];

export const REVIEW_TEST = /\.review\.test\.[cm]?[jt]sx?$/;

export function credentialIn(text) {
  return CREDENTIALS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

async function walk(root, relativeDirectory, extensions) {
  const entries = await readdir(path.join(root, relativeDirectory), { withFileTypes: true }).catch(
    (error) => {
      if (error.code === "ENOENT" && !SOURCE_ROOTS.includes(relativeDirectory)) return [];
      throw error;
    },
  );
  const files = [];
  for (const entry of entries) {
    const relativePath = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) {
      if (!NEVER_WALKED.has(entry.name))
        files.push(...(await walk(root, relativePath, extensions)));
    } else if (extensions.has(path.extname(entry.name))) files.push(relativePath);
  }
  return files;
}

export async function sourceTextViolations(root) {
  const violations = [];
  for (const top of SOURCE_ROOTS) {
    for (const file of await walk(root, top, SOURCE_EXTENSIONS)) {
      const bytes = await readFile(path.join(root, file));
      if (bytes.includes(0)) violations.push(`${file}: contains a NUL byte`);
      try {
        decoder.decode(bytes);
      } catch {
        violations.push(`${file}: is not valid UTF-8`);
      }
      if (REVIEW_TEST.test(file))
        violations.push(
          `${file}: a reviewer's finding test; rename it into the test file of the module it protects (\`foo.test.ts\` beside \`foo.ts\`) so it stays as the regression test`,
        );
    }
  }
  for (const top of CREDENTIAL_ROOTS) {
    for (const file of await walk(root, top, TEXT_EXTENSIONS)) {
      const found = credentialIn(await readFile(path.join(root, file), "utf8"));
      if (found)
        violations.push(
          `${file}: holds what looks like ${found}; a secret lives in the environment (config/env-registry.mjs), and a leaked one is rotated, not just deleted`,
        );
    }
  }
  return violations;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = await sourceTextViolations(process.cwd());
  if (violations.length > 0) {
    console.error(
      `Source text integrity violations:\n${violations.map((v) => `- ${v}`).join("\n")}`,
    );
    process.exit(1);
  }
  console.log(
    "source-text: source files are valid UTF-8 without NUL bytes, and no credential or review test is committed",
  );
}
