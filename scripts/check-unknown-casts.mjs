import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

/**
 * A value is parsed or typed at its source, never cast through `unknown` in production code.
 *
 * `x as unknown as T` tells the compiler to stop checking: a renamed column, a changed jsonb
 * payload or a raw SQL result of a new shape still compiles and fails at runtime. A jsonb column
 * takes `$type<>()`, a payload from outside is parsed with zod, and a reader that needs a
 * transaction takes `DbExecutor`. The casts left in `src` (tests and `*-test-fixtures` files
 * excepted) are counted per file in `scripts/ratchets.json`'s `unknown-casts` section, and a
 * count may only fall: `--write` banks a fall, `--absorb "<why>"` records a rise with its reason.
 */

const ROOT = process.cwd();
const CAST = /\bas\s+unknown\s+as\b/g;

/** How many `as unknown as` casts a source holds, comments included: a cast in a comment is rare. */
export function countUnknownCasts(source) {
  return [...source.matchAll(CAST)].length;
}

/** Production source: not a test, a test fixture, test support or the shared harness. */
export function isProductionSource(file) {
  const posix = file.split(path.sep).join("/");
  if (posix.startsWith("src/test/")) return false;
  if (!/\.[cm]?[jt]sx?$/.test(posix) || posix.endsWith(".d.ts")) return false;
  return !/(\.test\.|\.test-support\.|-test-fixtures\.)/.test(posix);
}

async function walk(relativeDirectory) {
  return filesUnder(
    relativeDirectory,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relativePath) => isProductionSource(relativePath),
  );
}

async function main() {
  const counts = new Map();
  for (const file of await walk("src")) {
    const count = countUnknownCasts(await readFile(path.join(ROOT, file), "utf8"));
    if (count > 0) counts.set(file, count);
  }
  const { counts: baseline, exists } = await readCounts(ROOT, "unknown-casts");
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    process.exit(
      await bankCounts({
        root: ROOT,
        guard: "unknown-casts",
        counts,
        allowed: baseline,
        exists,
        note: "`as unknown as` casts left in production src, per file. Written by `node scripts/check-unknown-casts.mjs --write`. This number may only go down — see scripts/check-unknown-casts.mjs.",
        refusal: "Type or parse the value at its source instead of casting it through unknown",
        absorb,
        summary: (files, total) => `${files} files, ${total} casts left`,
      }),
    );
  }
  const violations = [];
  for (const [file, count] of counts) {
    const allowed = baseline[file];
    if (allowed === undefined || count > allowed) {
      violations.push(
        `${file}: ${count} \`as unknown as\` cast${count === 1 ? "" : "s"}, baseline allows ${allowed ?? 0}. Type the value at its source ($type<>() on a jsonb column, zod for a payload, DbExecutor for a transaction).`,
      );
    } else if (count < allowed) {
      violations.push(
        `${file}: down to ${count} from ${allowed} — bank it in this change (\`node scripts/check-unknown-casts.mjs --write\`).`,
      );
    }
  }
  for (const file of Object.keys(baseline)) {
    if (!counts.has(file)) {
      violations.push(
        `${file}: no casts left — remove its baseline entry (\`node scripts/check-unknown-casts.mjs --write\`).`,
      );
    }
  }
  if (violations.length > 0) {
    console.error(`unknown-casts violations:\n${violations.map((v) => `- ${v}`).join("\n")}`);
    process.exit(1);
  }
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  console.log(`unknown-casts: nothing grew — ${total} casts across ${counts.size} files`);
}

if (import.meta.main) await main();
