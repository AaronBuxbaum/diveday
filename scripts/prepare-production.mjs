import process from "node:process";
import { runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

/** Gets the production database ready for a release, whichever host builds it, and refuses the release if it cannot. */
const STEPS = /** @type {const} */ ([
  // The cheapest refusal a human has to act on: a required key that is missing (issue #2244).
  ["node", ["scripts/check-env.mjs"], SUBPROCESS_TIMEOUTS.nodeScript],
  // The previous release still serves and there are no down migrations (ADR 20260806-destructive-migration-guard).
  ["node", ["scripts/check-migrations.mjs"], SUBPROCESS_TIMEOUTS.nodeScript],
  // `drizzle-kit migrate` refuses the same tree, without saying how to fix it.
  ["node", ["scripts/check-migration-graph.mjs"], SUBPROCESS_TIMEOUTS.nodeScript],
  ["pnpm", ["db:migrate"], SUBPROCESS_TIMEOUTS.migrate],
  // A well-formed but wrong sealing key shows only against the stored data (issue #2999).
  ["pnpm", ["exec", "tsx", "scripts/check-sealing-keys.ts"], SUBPROCESS_TIMEOUTS.nodeScript],
]);

for (const [command, args, timeoutMs] of STEPS) {
  const result = runBounded(command, [...args], { stdio: "inherit", timeoutMs });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
