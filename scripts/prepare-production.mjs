import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

/** Gets the production database ready for a release, whichever host builds it, and refuses the release if it cannot. */
export const STEPS = /** @type {const} */ ([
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

/** Postgres quotes the row that stopped a migration, and GitHub's logs are public: names only. @param {string} output */
export function withoutRows(output) {
  const named = ["code", "table", "column", "constraint"].flatMap((field) => {
    const value = output.match(new RegExp(`^\\s*${field}: '(\\w{1,63})'`, "m"))?.[1];
    return value ? [`${field} ${value}`] : [];
  });
  return `The migration failed: ${named.join(", ") || "no Postgres error code"}. Run it against a copy of the database to see the row.`;
}

function prepare() {
  const isPublic = process.env.GITHUB_ACTIONS === "true";
  for (const [command, args, timeoutMs] of STEPS) {
    const quiet = isPublic && args[0] === "db:migrate";
    const result = runBounded(command, [...args], {
      stdio: quiet ? "pipe" : "inherit",
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeoutMs,
    });
    if (quiet && result.status !== 0) {
      console.error(withoutRows(`${result.stdout}\n${result.stderr}`));
    }
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) prepare();
