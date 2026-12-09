import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

/**
 * The diver surfaces only shrink unless a change says why they grew.
 *
 * A diver's pages (`src/app/s`, the shop's public site, and `src/app/(token)`, the links a diver
 * opens from an email) are the code every booking-path change reads first, and they had grown to
 * tens of thousands of lines, much of it prose about how they got that way. The file-length half
 * of `check-page-length.mjs` only sees one file at a time, and a split keeps the total. This
 * guard banks each surface's non-test line count in the `surface-size` section of
 * `scripts/ratchets.json`: a fall is banked with `--write`, and a rise needs
 * `--absorb "<why>"`, so the diff that grows a surface names what the lines buy.
 */

const ROOT = process.cwd();
const GUARD = "surface-size";
/** The diver-facing route trees whose total size is banked. */
export const SURFACES = ["src/app/s", "src/app/(token)"];
const SOURCE_FILE = /\.(?:ts|tsx|mjs|js|css)$/;
const SKIPPED = /\.test\.(?:ts|tsx|mjs|js)$|\.test-support\.ts$|\.stories\.tsx$/;

/**
 * Lines in a source text, the way an editor counts them: a trailing newline adds none.
 *
 * @param {string} source
 */
export function lineCount(source) {
  if (source.length === 0) return 0;
  return source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
}

/**
 * Compare totals against the baseline: one sentence per violation. Pure, for the test.
 *
 * @param {Map<string, number>} totals
 * @param {Record<string, number>} baseline
 */
export function compareSurfaces(totals, baseline) {
  const violations = [];
  for (const [surface, total] of totals) {
    const allowed = baseline[surface];
    if (allowed === undefined) {
      violations.push(
        `${surface}: ${total} lines and no baseline — bank it (\`node scripts/check-surface-size.mjs --write\`).`,
      );
    } else if (total > allowed) {
      violations.push(
        `${surface}: ${total} lines, baseline allows ${allowed}. Delete what the change made unneeded, or record why it grew (\`node scripts/check-surface-size.mjs --absorb "<why>"\`).`,
      );
    } else if (total < allowed) {
      violations.push(
        `${surface}: down to ${total} from ${allowed} — bank it in this change (\`node scripts/check-surface-size.mjs --write\`).`,
      );
    }
  }
  return violations;
}

async function measure() {
  const totals = new Map();
  for (const surface of SURFACES) {
    const entries = await readdir(path.join(ROOT, surface), {
      recursive: true,
      withFileTypes: true,
    });
    let total = 0;
    for (const entry of entries) {
      if (!entry.isFile() || !SOURCE_FILE.test(entry.name) || SKIPPED.test(entry.name)) continue;
      total += lineCount(await readFile(path.join(entry.parentPath, entry.name), "utf8"));
    }
    totals.set(surface, total);
  }
  return totals;
}

async function main() {
  const totals = await measure();
  const { counts: baseline, exists } = await readCounts(ROOT, GUARD);
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    return bankCounts({
      root: ROOT,
      guard: GUARD,
      counts: totals,
      allowed: baseline,
      exists,
      note: "Non-test source lines under each diver surface. Written by `node scripts/check-surface-size.mjs --write`. Each number may only go down unless `--absorb` records why — see scripts/check-surface-size.mjs.",
      refusal: "A diver surface grows only with a reason",
      absorb,
      summary: (surfaces, total) => `${surfaces} surfaces, ${total} lines`,
    });
  }
  const violations = compareSurfaces(totals, baseline);
  if (violations.length > 0) {
    console.error(`surface-size violations:\n${violations.map((v) => `- ${v}`).join("\n")}`);
    return 1;
  }
  console.log(
    `surface-size: ok — ${[...totals].map(([surface, total]) => `${surface} ${total}`).join(", ")}`,
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(await main());
}
