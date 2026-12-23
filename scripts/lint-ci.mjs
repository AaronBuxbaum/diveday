#!/usr/bin/env node
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { readBounded, runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const RULE_INPUT =
  /^(?:biome\.json|package\.json|pnpm-lock\.yaml|scripts\/lint-(?:ci\.mjs|rules\/.*))$/;

export function changedFiles(base, read = readBounded) {
  try {
    return read(
      "git",
      ["diff", "--name-only", "--no-renames", "--diff-filter=d", "-z", `${base}...HEAD`],
      { encoding: "utf8", timeoutMs: SUBPROCESS_TIMEOUTS.git },
    )
      .split("\0")
      .filter(Boolean);
  } catch {
    return null;
  }
}

export function lintCommands(changed) {
  if (changed === null || changed.some((file) => RULE_INPUT.test(file))) return [["check", "."]];
  const commands = [["check", ".", "--skip=plugin"]];
  if (changed.length > 0) {
    commands.push([
      "lint",
      "--only=plugin",
      "--files-ignore-unknown=true",
      "--no-errors-on-unmatched",
      ...changed,
    ]);
  }
  return commands;
}

export function lintCI(base, { run = runBounded, read = readBounded } = {}) {
  let status = 0;
  for (const args of lintCommands(changedFiles(base, read))) {
    const result = run("pnpm", ["exec", "biome", ...args], {
      stdio: "inherit",
      timeoutMs: SUBPROCESS_TIMEOUTS.build,
    });
    status ||= result.status ?? 1;
  }
  return status;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = process.argv[process.argv.indexOf("--base") + 1];
  if (!process.argv.includes("--base") || !base) {
    process.stderr.write("lint-ci: pass --base <commit>\n");
    process.exitCode = 2;
  } else process.exitCode = lintCI(base);
}
