import path from "node:path";
import { fileURLToPath } from "node:url";

import { runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

/**
 * `pnpm regen`: rewrite the generated file a merge can leave stale, the export-bundle snapshot.
 * The merge drivers in `scripts/merge-drivers.mjs` keep a merge from stopping on it.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function steps() {
  return [
    {
      label: "export-bundle snapshot",
      command: "pnpm",
      args: ["exec", "vitest", "run", "src/db/export/bundle.snapshot.test.ts", "-u"],
      timeoutMs: SUBPROCESS_TIMEOUTS.regenerateSnapshot,
    },
  ];
}

function main() {
  let failed = 0;
  for (const step of steps()) {
    const result = runBounded(step.command, step.args, {
      cwd: ROOT,
      encoding: "utf8",
      timeoutMs: step.timeoutMs,
    });
    if (result.status === 0) {
      console.log(`regen: ${step.label} ok`);
      continue;
    }
    failed += 1;
    console.error(`regen: ${step.label} FAILED — ${step.command} ${step.args.join(" ")}`);
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim().split("\n");
    console.error(output.slice(-15).join("\n"));
  }
  const changed = runBounded("git", ["status", "--short"], {
    cwd: ROOT,
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.git,
  });
  console.log(`regen: working tree now\n${changed.stdout?.trim() || "(clean)"}`);
  process.exit(failed === 0 ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
