#!/usr/bin/env node
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { SAFETY_FILES } from "./coverage-safety-files.mjs";

/**
 * Which changed paths can move the branch coverage of the safety files, so ci.yml's `changes` job
 * can skip the v8 collector in the four unit shards and the `coverage-floors` job on a pull
 * request that touched none of them. A push to main always runs both (the backstop for a test
 * deleted somewhere this list does not look).
 *
 * Reads changed paths on stdin, one per line; prints the relevant ones.
 */

/**
 * A safety file and its siblings: `readiness.ts` -> `readiness.test.ts`, `readiness.*.test.ts`. A
 * safety file inside a folder module (`readiness/calculate.ts`) also counts the tests that sit
 * beside the folder (`readiness.test.ts`, `readiness-edges.test.ts`), where its door's tests live.
 */
const SAFETY_STEMS = SAFETY_FILES.map((file) => file.replace(/\.[cm]?[jt]sx?$/, ""));

/** Config and harness that decide what is measured or how the tests run. */
const SHARED = [
  /^vitest\.config\./,
  /^src\/test\//,
  /^scripts\/coverage-/,
  /^package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^\.github\/workflows\/ci\.yml$/,
  /^\.github\/actions\/setup\//,
];

export function coverageRelevant(file) {
  if (SHARED.some((pattern) => pattern.test(file))) return true;
  const dir = path.posix.dirname(file);
  const base = path.posix.basename(file);
  const sibling = (name) =>
    base === `${name}.ts` || base.startsWith(`${name}.`) || base.startsWith(`${name}-`);
  return SAFETY_STEMS.some((stem) => {
    const stemDir = path.posix.dirname(stem);
    if (stemDir === dir) return sibling(path.posix.basename(stem));
    return path.posix.dirname(stemDir) === dir && sibling(path.posix.basename(stemDir));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Actions can pipe a large diff through a nonblocking fd. Await every chunk
  // through EOF; synchronous fd reads can throw EAGAIN before git finishes.
  process.stdin.setEncoding("utf8");
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const lines = input.split("\n").filter(Boolean);
  for (const line of lines.filter(coverageRelevant)) console.log(line);
}
