import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

/** Every action a `"use server"` file under `src` exports is made by a declaring function imported from its own module, or is banked as one that is not. */
const ROOT = process.cwd();
const GUARD = "action-doors";

export const DOORS = {
  defineAction: "@/features/platform/server-action",
  defineAnswer: "@/features/platform/server-action",
  defineTokenAction: "@/features/platform/token-action",
  defineTokenAnswer: "@/features/platform/token-action",
  definePublicAction: "@/features/platform/public-action",
  definePublicAnswer: "@/features/platform/public-action",
};

const DIRECTIVE = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use server["']/;
const EXPORT = /^export\b(?!\s+(?:type|interface)\b)[^\n]*/gm;
const MADE = /^export\s+const\s+\w+\s*=\s*(\w+)\s*[(<]/;
const FIX =
  "Build the action with defineAction or defineAnswer (staff), defineTokenAction or defineTokenAnswer (a link or a shop's public pages), or definePublicAction or definePublicAnswer (no session), imported from src/features/platform. A helper or a constant moves to a module with no 'use server'";

function importsDoor(source, name) {
  const module = DOORS[name];
  if (!module) return false;
  return [...source.matchAll(/^import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/gm)].some(
    ([, names, from]) => from === module && names.split(",").some((each) => each.trim() === name),
  );
}

export function isActionFile(source) {
  return DIRECTIVE.test(source);
}

export function actionsWithNoDoor(source) {
  if (!isActionFile(source)) return [];
  return [...source.matchAll(EXPORT)]
    .map(([statement]) => statement.trim())
    .filter((statement) => {
      const made = MADE.exec(statement)?.[1];
      return !made || !importsDoor(source, made);
    });
}

export function compareDoors(counts, allowed) {
  return Object.entries(counts)
    .filter(([file, count]) => count > (allowed[file] ?? 0))
    .map(
      ([file, count]) =>
        `${file}: ${count} action(s) no declaring function made, ${allowed[file] ?? 0} banked. ${FIX}.`,
    );
}

async function countAll() {
  const files = await filesUnder(
    "src",
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => /\.tsx?$/.test(relative) && !/\.test\.tsx?$/.test(relative),
  );
  const counts = {};
  let actionFiles = 0;
  for (const found of files) {
    const source = await readFile(path.join(ROOT, found), "utf8");
    if (!isActionFile(source)) continue;
    actionFiles += 1;
    const count = actionsWithNoDoor(source).length;
    if (count > 0) counts[found.split(path.sep).join("/")] = count;
  }
  return { counts, actionFiles };
}

async function main() {
  const { counts, actionFiles } = await countAll();
  const { counts: allowed, exists } = await readCounts(ROOT, GUARD);
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    process.exit(
      await bankCounts({
        root: ROOT,
        guard: GUARD,
        counts,
        allowed,
        exists,
        note: "Exported actions no declaring function made, per 'use server' file under src. Written by `node scripts/check-action-doors.mjs --write`. The list may only shrink; see scripts/check-action-doors.mjs.",
        refusal: FIX,
        absorb,
        summary: (files, total) => `${total} actions in ${files} files name no declaring function`,
      }),
    );
  }
  const problems = compareDoors(counts, allowed);
  const paid = Object.entries(allowed).filter(([file, count]) => (counts[file] ?? 0) < count);
  problems.push(
    ...paid.map(
      ([file]) =>
        `${file}: banked with undeclared actions and has fewer now. Bank it: node scripts/check-action-doors.mjs --write.`,
    ),
  );
  if (problems.length > 0) {
    console.error(`action-doors:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `action-doors: ${actionFiles} "use server" files, ${Object.keys(counts).length} banked with undeclared actions`,
  );
}

if (import.meta.main) await main();
