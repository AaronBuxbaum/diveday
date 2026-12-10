import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";

/**
 * Roll-call marks are ordered in one place.
 *
 * The scan refuses sorting a mark by hand (`asc(`/`desc(`/a bare `.orderBy(` on
 * `occurredAt`, `createdAt` or `seq`, a raw `${T.x} desc`, a raw `${T.seq}`) and
 * comparing two marks' order columns (`gt(`, `lt(`, …) anywhere but
 * `src/db/boarding/roll-call-order.ts`, where `T` is `seatMarks`, `crewMarks`,
 * `rollCallEventsBothSubjects` or an `alias()` of one. Forgetting `seq` once left
 * every test green and a diver reading as back aboard (ADR
 * 20260815-roll-call-order-is-a-property-of-the-data). Projecting `seq` to sort
 * in memory is fine; `compareMarkOrder` (src/lib/boarding/roll-call.ts) sorts it.
 */

const ROOT = process.cwd();
const GUARDED_ROOTS = ["src/db", "src/features", "src/app", "src/lib"];
const SCHEMA_DIR = "src/db/schema";
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx"]);
const IS_TEST = /\.test\.tsx?$/;
const MARK_TABLES = ["seatMarks", "crewMarks", "rollCallEventsBothSubjects"];
const ORDER_HOME = "src/db/boarding/roll-call-order.ts";

/** The roll-call tables and views plus every name an `alias()` of one binds in `source`. */
export function rollCallNames(source) {
  const names = [...MARK_TABLES];
  const aliasOf = new RegExp(
    String.raw`\b(?:const|let)\s+(\w+)\s*=\s*alias\(\s*(?:${MARK_TABLES.join("|")})\b`,
    "g",
  );
  for (const match of source.matchAll(aliasOf)) names.push(match[1]);
  return names;
}

/** Hand-written orderings or comparisons on a roll-call mark's order columns in `source`. */
export function findHandOrderedMarks(source) {
  const lines = source.split("\n");
  const name = `(?:${rollCallNames(source).join("|")})`;
  const pattern = new RegExp(
    [
      String.raw`\b(?:asc|desc)\(\s*${name}\.(?:occurredAt|createdAt|seq)\b`,
      String.raw`\b(?:gt|lt|gte|lte)\(\s*${name}\.(?:occurredAt|createdAt|seq)\s*,\s*\w+\.(?:occurredAt|createdAt|seq)\b`,
      String.raw`\b(?:gt|lt|gte|lte)\(\s*${name}\.seq\b`,
      String.raw`,\s*${name}\.seq\s*\)`,
      String.raw`\.orderBy\(\s*${name}\.(?:occurredAt|createdAt|seq)\b`,
      String.raw`\$\{${name}\.(?:occurredAt|createdAt|seq)\}\s+(?:asc|desc)\b`,
      String.raw`\$\{${name}\.seq\}`,
    ].join("|"),
    "i",
  );
  const findings = [];
  lines.forEach((line, index) => {
    if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) return;
    if (pattern.test(line)) findings.push({ line: index + 1, text: line.trim() });
  });
  return findings;
}

async function main() {
  const orderings = [];
  for (const root of GUARDED_ROOTS) {
    for (const file of await filesUnder(
      root,
      (relativeDirectory) => readdir(path.join(ROOT, relativeDirectory), { withFileTypes: true }),
      (relativePath) => SOURCE_EXTENSIONS.has(path.extname(relativePath)),
    )) {
      if (IS_TEST.test(file)) continue;
      if (path.normalize(file).startsWith(path.normalize(SCHEMA_DIR))) continue;
      if (path.normalize(file) === path.normalize(ORDER_HOME)) continue;
      const source = await readFile(path.join(ROOT, file), "utf8");
      for (const finding of findHandOrderedMarks(source)) {
        orderings.push(`${file}:${finding.line}: ${finding.text}`);
      }
    }
  }
  if (orderings.length > 0) {
    console.error(
      `Roll-call marks ordered by hand:\n${orderings.map((line) => `- ${line}`).join("\n")}`,
    );
    console.error(
      "Use `newestMarkFirst()`, `oldestMarkFirst()` or `isNewerMark()` from src/db/boarding/roll-call-order.ts, or `compareMarkOrder` from src/lib/boarding/roll-call.ts in memory: the order is occurred_at, created_at, seq, and a hand-written copy is how one of them goes missing.",
    );
    process.exit(1);
  }
  console.log("roll-call-order: roll-call marks are ordered in one place");
}

if (import.meta.main) await main();
