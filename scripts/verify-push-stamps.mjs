// The stamp that says HEAD passed the gate, and where it is kept.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gitReader } from "./stack-map.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Name of the stamp file inside the git dir (`git rev-parse --git-path`). */
export const STAMP = "diveday-verified.json";

/** Coverage in a stamp follows the actual browser plan in either verification mode. */
export function stampCoverage({ specs, verdict, decision, own }) {
  return {
    specs,
    ...(own ? { ownCi: own } : {}),
    baseCi: verdict.unknown
      ? { unknown: verdict.unknown }
      : {
          red: verdict.red,
          ran: [...decision.files, ...decision.specs.filter((spec) => specs.includes(spec))],
        },
  };
}

/** The sha-keyed stamps' directory in the common git dir, shared by every worktree. */
export const STAMP_DIR = "diveday-verified";

/** Where the sha-keyed stamp for `sha` lives under `commonDir`, or null for a non-sha. */
export function verifiedFile(commonDir, sha) {
  if (!commonDir || !/^[0-9a-f]{7,64}$/.test(sha ?? "")) return null;
  return path.join(commonDir, STAMP_DIR, sha);
}

/**
 * Writes the stamp twice: the per-worktree file, and `<git common dir>/diveday-verified/<sha>`,
 * which every worktree of the clone shares.
 */
export function writeStamps(
  stamp,
  {
    git = gitReader(ROOT),
    write = writeFileSync,
    mkdir = (dir) => mkdirSync(dir, { recursive: true }),
  } = {},
) {
  const text = `${JSON.stringify(stamp, null, 2)}\n`;
  const own = gitPath(git, STAMP);
  if (own) write(own, text);
  const shared = verifiedFile(
    git(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    stamp.sha,
  );
  if (shared) {
    mkdir(path.dirname(shared));
    write(shared, text);
  }
}

export function gitPath(git, name) {
  const relative = git(["rev-parse", "--git-path", name]);
  return relative ? path.resolve(ROOT, relative) : null;
}
