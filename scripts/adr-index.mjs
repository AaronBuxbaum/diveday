#!/usr/bin/env node
// Prints the ADR index: one row per ADR — its id and the first five words of its title —
// sorted by id. Nothing stores it: a table
// that every new ADR appended to conflicted whenever two stacked layers each added a record.
//
//   node scripts/adr-index.mjs
//
// Two columns and five words because the index is what a reviewer is pointed at: with whole
// titles and statuses it reached 6,244 words (about 8k tokens) by 2026-10-11, the
// heaviest "read this first" in the repository. The id is the lookup key and the file name
// (`<id>.md`), so it is written bare rather than as a link that spells it twice.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const DECISIONS_DIR = "docs/architecture/decisions";

/** Every ADR file name in the directory, sorted: everything but the README and the template. */
export function adrFiles(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".md") && name !== "README.md" && name !== "0000-template.md")
    .sort();
}

/** `{ id, title, status }` from one ADR's text. */
export function adrSummary(filename, contents) {
  const id = filename.replace(/\.md$/, "");
  const title = contents.match(/^#\s+\S+\s+[—-]\s+(.+)$/m)?.[1]?.trim() ?? "";
  const status = contents.match(/^- \*\*Status:\*\*\s+(Proposed|Accepted)/m)?.[1] ?? "";
  return { id, title, status };
}

const cell = (text) => text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");

export const TITLE_WORDS = 5;

/** The first TITLE_WORDS words of a title, with an ellipsis when that cut something. */
export function shortTitle(title) {
  const words = title.split(/\s+/).filter(Boolean);
  return words.length > TITLE_WORDS ? `${words.slice(0, TITLE_WORDS).join(" ")}…` : words.join(" ");
}

/** The Decision cell: the short title, marked when the record is not yet accepted. */
function decisionCell({ title, status }) {
  const short = cell(shortTitle(title));
  return status === "Proposed" ? `${short} (proposed)` : short;
}

/** The table, header included, one line per ADR. */
export function indexTable(summaries) {
  const rows = summaries.map((summary) => `| ${summary.id} | ${decisionCell(summary)} |`);
  return ["| ADR | Decision |", "| --- | --- |", ...rows].join("\n");
}

/** The index, read from the tree at `root`. */
export function indexFor(root) {
  const dir = path.join(root, DECISIONS_DIR);
  return indexTable(
    adrFiles(dir).map((name) => adrSummary(name, readFileSync(path.join(dir, name), "utf8"))),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(indexFor(path.join(path.dirname(fileURLToPath(import.meta.url)), "..")));
}
