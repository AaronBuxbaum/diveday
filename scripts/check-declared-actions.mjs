import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

/**
 * A staff mutation is a `defineAction` declaration, never a hand-written action.
 *
 * `defineAction` (`src/features/platform/server-action.ts`) is the one place a staff action reads
 * the session, asks its gates, parses its form and lands. A hand-written `export async function`
 * in a staff `"use server"` file assembles those again, and refusals drift between near-identical
 * buttons. The hand-written actions left under `src/app/shop` are counted per file in
 * `scripts/ratchets.json`'s `declared-actions` section, and a count may only fall: a new file
 * declares every action, `--write` banks a fall, `--absorb "<why>"` records a rise with its reason.
 */

const ROOT = process.cwd();
const SCOPE = "src/app/shop";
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
  const files = await filesUnder(
    SCOPE,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    isSource,
  );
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
        note: 'Hand-written exported actions left in staff "use server" files, per file. Written by `node scripts/check-declared-actions.mjs --write`. This number may only go down — see scripts/check-declared-actions.mjs.',
        refusal: "Declare the action through defineAction (src/features/platform/server-action.ts)",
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
        `${file}: ${count} hand-written action${count === 1 ? "" : "s"}, baseline allows ${allowed ?? 0}. Declare it with defineAction (src/features/platform/server-action.ts).`,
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
