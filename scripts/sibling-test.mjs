#!/usr/bin/env node
// A `PostToolUse` hook on `Edit`/`Write` that runs the edited file's own unit tests and hands a
// failure back to the session in seconds.

import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export const FAST_PROJECTS = ["lib", "guards", "scripts", "node"];
const SOURCE = /^(.+)\.(?:ts|tsx|mjs)$/;
const TEST = /\.test\.(?:ts|tsx|mjs)$/;
const REPORT_LINES = 60;

export function siblingTests(filePath, listDirectory, root = ROOT) {
  if (typeof filePath !== "string" || !filePath) return [];
  const resolved = path.resolve(root, filePath);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return [];
  if (relative.split(path.sep).includes("node_modules")) return [];
  const name = path.basename(relative);
  if (TEST.test(name)) return [relative];
  const stem = SOURCE.exec(name)?.[1];
  if (!stem) return [];
  const directory = path.dirname(relative);
  return listDirectory(directory)
    .filter(
      (entry) =>
        TEST.test(entry) && (entry.startsWith(`${stem}.test.`) || entry.startsWith(`${stem}.`)),
    )
    .filter((entry) => entry.slice(stem.length + 1).split(".").length <= 3)
    .sort()
    .map((entry) => path.join(directory, entry));
}

export function vitestArguments(tests) {
  return [
    "run",
    ...tests,
    ...FAST_PROJECTS.flatMap((project) => ["--project", project]),
    "--passWithNoTests",
    "--reporter=dot",
  ];
}

export function failureReport(output, lines = REPORT_LINES) {
  return output.trim().split("\n").slice(-lines).join("\n");
}

function listUnder(root) {
  return (directory) => {
    try {
      return readdirSync(path.join(root, directory));
    } catch {
      return [];
    }
  };
}

async function main() {
  let payload = "";
  for await (const chunk of process.stdin) payload += chunk;
  const tests = siblingTests(JSON.parse(payload).tool_input?.file_path, listUnder(ROOT));
  if (tests.length === 0) return;
  const vitest = path.join(ROOT, "node_modules/.bin/vitest");
  if (!existsSync(vitest)) return;
  const result = runBounded(vitest, vitestArguments(tests), {
    cwd: ROOT,
    encoding: "utf8",
    shell: false,
    timeoutMs: SUBPROCESS_TIMEOUTS.siblingTest,
  });
  if (result.error || result.status === 0 || result.status === null) return;
  console.error(
    `The edited file's own tests fail (${tests.join(", ")}). Fix them now, while the edit is in hand.\n\n${failureReport(`${result.stdout ?? ""}${result.stderr ?? ""}`)}`,
  );
  process.exit(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch {
    process.exit(0);
  }
}
