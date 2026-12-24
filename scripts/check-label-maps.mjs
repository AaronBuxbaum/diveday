#!/usr/bin/env node
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { labelModuleSources, messageKeyMaps } from "./label-map-source.mjs";
import { withoutComments } from "./source-tree.mjs";

/**
 * Every closed message-key map in `src/i18n` and in a feature's `labels.ts` has exactly one row in
 * the label-maps table, and every row names a map that exists.
 *
 * The table (`src/i18n/label-maps.test.ts` and its `label-maps-*-test-fixtures.ts`) renders each
 * map's every code in every locale. A map is private to its module, so there is nothing to import:
 * the maps are found as `const NAME: Record<…MessageKey…>` in the source, and the rows as their
 * literal `module: "…", map: "…"` pair.
 *
 * @guard label-maps
 * @rule i18n
 */

const GUARD = "label-maps";
const I18N = "src/i18n";
const TABLE_FILE = /^label-maps(?:\.test|-[\w-]+-test-fixtures)\.ts$/;
const ROW = /module:\s*"([^"]+)",\s*map:\s*"([^"]+)"/g;
const MODULE_KEY = /^\s*module:/gm;
const CASES_LIST = /const CASES\b[^=]*=\s*\[([\s\S]*?)\n\];/;
const FIXTURE_CASES = /export const (\w+_LABEL_MAP_CASES)\b/g;

/** The rows of the table files, as `{ id: "<module> <map>", file, line }`. */
export function tableRows(tables) {
  const rows = [];
  const problems = [];
  for (const [file, source] of tables) {
    const code = withoutComments(source);
    const found = [...code.matchAll(ROW)];
    const keys = (code.match(MODULE_KEY) ?? []).length;
    if (keys !== found.length) {
      problems.push(
        `${file}: ${keys} \`module:\` keys but ${found.length} literal \`module: "…", map: "…"\` pairs; write each row's module and map as two adjacent string literals`,
      );
    }
    for (const match of found) {
      rows.push({
        id: `${match[1]} ${match[2]}`,
        file,
        line: code.slice(0, match.index).split("\n").length,
      });
    }
  }
  return { rows, problems };
}

/** Every way the maps in `modules` and the rows in `tables` disagree. */
export function labelMapProblems({ modules, tables }) {
  const { rows, problems } = tableRows(tables);
  const rendered = tables
    .filter(([file]) => file.endsWith(".test.ts"))
    .map(([, source]) => withoutComments(source).match(CASES_LIST)?.[1] ?? "")
    .join("\n");
  for (const [file, source] of tables) {
    if (file.endsWith(".test.ts")) continue;
    if (!ROW.test(withoutComments(source))) continue;
    ROW.lastIndex = 0;
    const exported = [...withoutComments(source).matchAll(FIXTURE_CASES)].map((match) => match[1]);
    if (exported.length === 0)
      problems.push(`${file}: holds rows but exports no \`…_LABEL_MAP_CASES\` list`);
    for (const name of exported) {
      if (!new RegExp(`\\.\\.\\.${name}\\b`).test(rendered))
        problems.push(
          `${file}: ${name} is not spread into CASES in label-maps.test.ts, so its rows render nowhere`,
        );
    }
  }
  const maps = modules.flatMap(([module, source]) =>
    messageKeyMaps(withoutComments(source)).map((map) => `${module} ${map}`),
  );
  if (maps.length === 0) problems.push("the scan found no message-key map at all");
  if (rows.length === 0) problems.push("the table files hold no row at all");
  const rowIds = new Set(rows.map((row) => row.id));
  const mapIds = new Set(maps);
  for (const map of maps) {
    if (!rowIds.has(map))
      problems.push(`${map} has no row in the label-maps table; add one that renders every code`);
  }
  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.id)) problems.push(`${row.file}:${row.line}: ${row.id} has a second row`);
    seen.add(row.id);
    if (!mapIds.has(row.id))
      problems.push(
        `${row.file}:${row.line}: ${row.id} names no map in the source; delete the row`,
      );
  }
  return problems;
}

async function tableSources(root) {
  const names = (await readdir(path.join(root, I18N))).filter((name) => TABLE_FILE.test(name));
  return Promise.all(
    names
      .sort()
      .map(async (name) => [
        `${I18N}/${name}`,
        await readFile(path.join(root, I18N, name), "utf8"),
      ]),
  );
}

async function main() {
  const root = process.cwd();
  const problems = labelMapProblems({
    modules: await labelModuleSources(root),
    tables: await tableSources(root),
  });
  if (problems.length > 0) {
    console.error(`${GUARD}:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`${GUARD}: every message-key map has one row in the label-maps table`);
}

if (import.meta.main) await main();
