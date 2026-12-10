import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { filesUnder } from "./files-under.mjs";

/**
 * A mutation is a declaration, never a hand-written action: `defineAction` for a staff page,
 * `defineTokenAction` for a page a bearer opens without a staff session (a diver's link, a shop's
 * public pages).
 *
 * The declaration (`src/features/platform/server-action.ts`, `token-action.ts`) is the one place an
 * action opens its session or its door, parses its form and lands. A hand-written
 * `export async function` in a `"use server"` file assembles those again, and refusals drift
 * between near-identical buttons. A hand-written exported action in a "use server" file under the
 * scopes below is refused.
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
  const violations = [...counts].map(
    ([file, count]) =>
      `${file}: ${count} hand-written action${count === 1 ? "" : "s"}. Declare ${count === 1 ? "it" : "them"} with defineAction (staff) or defineTokenAction (a link or a public page), in src/features/platform/.`,
  );
  if (violations.length > 0) {
    console.error(`declared-actions violations:\n${violations.map((v) => `- ${v}`).join("\n")}`);
    process.exit(1);
  }
  console.log("declared-actions: every action under the scopes is declared");
}

if (import.meta.main) await main();
