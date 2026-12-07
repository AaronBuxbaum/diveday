import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

/**
 * A mutation is a declaration, never a hand-written action: `defineAction` for a staff page,
 * `defineTokenAction` for a page a bearer opens without a staff session (a diver's link, a shop's
 * public pages).
 *
 * The declaration (`src/features/platform/server-action.ts`, `token-action.ts`) is the one place an
 * action opens its session or its door, parses its form and lands. A hand-written
 * `export async function` in a `"use server"` file assembles those again, and refusals drift
 * between near-identical buttons. The hand-written actions left under the scopes below are counted per file in
 * `scripts/ratchets.json`'s `declared-actions` section, and a count may only fall: a new file
 * declares every action, `--write` banks a fall, `--absorb "<why>"` records a rise with its reason.
 */

const ROOT = process.cwd();
/** Staff pages, diver links, a shop's public pages. */
const SCOPES = ["src/app/shop", "src/app/(token)", "src/app/s"];
const HAND_WRITTEN = /^export\s+(?:async\s+function\s+\w+|const\s+\w+\s*=\s*async\b)/gm;

/** Whether a module is a server-action file: `"use server"` is its first statement. */
export function isServerActionFile(source) {
  const body = source.replace(/^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, "");
  return /^["']use server["']/.test(body);
}

/** How many exported actions a server-action file writes by hand rather than declaring. */
export function countHandWrittenActions(source) {
  if (!isServerActionFile(source)) return 0;
  return [...source.matchAll(HAND_WRITTEN)].length;
}

function isSource(file) {
  return /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.endsWith(".d.ts");
}

async function main() {
  const counts = new Map();
  const files = [];
  for (const scope of SCOPES) {
    files.push(
      ...(await filesUnder(
        scope,
        (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
        isSource,
      )),
    );
  }
  for (const file of files) {
    const count = countHandWrittenActions(await readFile(path.join(ROOT, file), "utf8"));
    if (count > 0) counts.set(file.split(path.sep).join("/"), count);
  }
  const { counts: baseline, exists } = await readCounts(ROOT, "declared-actions");
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    process.exit(
      await bankCounts({
        root: ROOT,
        guard: "declared-actions",
        counts,
        allowed: baseline,
        exists,
        note: 'Hand-written exported actions left in "use server" files under src/app/shop, src/app/(token) and src/app/s, per file. Written by `node scripts/check-declared-actions.mjs --write`. This number may only go down — see scripts/check-declared-actions.mjs.',
        refusal:
          "Declare the action through defineAction or defineTokenAction (src/features/platform/)",
        absorb,
        summary: (fileCount, total) => `${fileCount} files, ${total} hand-written actions left`,
      }),
    );
  }
  const violations = [];
  for (const [file, count] of counts) {
    const allowed = baseline[file];
    if (allowed === undefined || count > allowed) {
      violations.push(
        `${file}: ${count} hand-written action${count === 1 ? "" : "s"}, baseline allows ${allowed ?? 0}. Declare it with defineAction (staff) or defineTokenAction (a link or a public page), in src/features/platform/.`,
      );
    } else if (count < allowed) {
      violations.push(
        `${file}: down to ${count} from ${allowed} — bank it in this change (\`node scripts/check-declared-actions.mjs --write\`).`,
      );
    }
  }
  for (const file of Object.keys(baseline)) {
    if (!counts.has(file)) {
      violations.push(
        `${file}: no hand-written actions left — remove its baseline entry (\`node scripts/check-declared-actions.mjs --write\`).`,
      );
    }
  }
  if (violations.length > 0) {
    console.error(`declared-actions violations:\n${violations.map((v) => `- ${v}`).join("\n")}`);
    process.exit(1);
  }
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  console.log(
    `declared-actions: nothing grew — ${total} hand-written actions across ${counts.size} files`,
  );
}

if (import.meta.main) await main();
