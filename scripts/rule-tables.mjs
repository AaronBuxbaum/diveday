#!/usr/bin/env node
// What a machine holds, per path-scoped rule file, printed from the holders themselves: the guards
// and GritQL rules whose `@rule` line names that rule file, with each holder's own sentence (a
// guard's header, a GritQL rule's diagnostic). Nothing is written. `pnpm check:repo agents`
// refuses a holder that names no rule file. It also counts the rule files' bullets that name no
// holder, the prose-only rules, so the number can go down.
//
//   node scripts/rule-tables.mjs [rule-file]

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { GUARDS, headerSentence, RULE_FILES } from "./rules-registry.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Every machine holder: `{ id, kind, holder, sentence }`. */
export function holders(root = ROOT, guardRows = GUARDS) {
  const guards = guardRows.map(([id, script]) => ({
    id,
    kind: "guard",
    holder: `pnpm check:repo ${id}`,
    sentence: headerSentence(readFileSync(path.join(root, "scripts", script), "utf8")),
  }));
  const dir = path.join(root, "scripts/lint-rules");
  const grit = readdirSync(dir)
    .filter((file) => file.endsWith(".grit"))
    .map((file) => {
      const id = file.slice(0, -".grit".length);
      const message =
        readFileSync(path.join(dir, file), "utf8").match(/message="([^"]*)"/)?.[1] ?? "";
      const text = message.replace(new RegExp(`^${id}:\\s*`), "");
      return {
        id,
        kind: "lint",
        holder: `Biome rule \`${id}\``,
        sentence: text.match(/^(.+?[.!?])(?:\s|$)/)?.[1] ?? text,
      };
    });
  return [...guards, ...grit];
}

const cell = (text) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

/** The generated section for one rule file. */
export function renderTable(name, all, assignment = RULE_FILES) {
  const ids = new Set(assignment[name] ?? []);
  const rows = all
    .filter((holder) => ids.has(holder.id))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id))
    .map((holder) => `| ${holder.holder} | ${cell(holder.sentence)} |`);
  return [`## ${name}`, "", "| Holder | Holds |", "| --- | --- |", ...rows].join("\n");
}

/** Every rule file's table. */
export function renderPage(all, assignment = RULE_FILES) {
  return [
    "# Held by a machine",
    "",
    "Each section is one `.claude/rules/` file and the guards and lint rules that hold it. A rule bullet ending `(held: <guard, rule or file>)` is one a machine refuses breaking; `pnpm check:repo agents` refuses a name that is none of those.",
    "",
    Object.keys(assignment)
      .map((name) => renderTable(name, all, assignment))
      .join("\n\n"),
    "",
  ].join("\n");
}

const HELD_MARKER = /\(held: ([^)]+)\)/g;

export function heldMarkers(text) {
  return [...text.matchAll(HELD_MARKER)].flatMap(([, list]) =>
    list.split(",").map((name) => name.trim().replace(/^`|`$/g, "")),
  );
}

export function unknownHeldMarkers(text, all, exists) {
  const names = new Set(all.map((holder) => holder.id));
  return heldMarkers(text).filter((name) => !names.has(name) && !exists(name));
}

/** A rule file's top-level rule bullets, and how many of them name no machine holder. */
export function proseOnlyRules(text, all) {
  const names = all.map((holder) => holder.id);
  const held = (bullet) =>
    heldMarkers(bullet).length > 0 ||
    names.some(
      (id) =>
        bullet.includes(`\`${id}\``) ||
        bullet.includes(`check:${id}`) ||
        bullet.includes(`check-${id}.mjs`),
    ) ||
    /\.test\.(?:ts|tsx|mjs)\b|\bscripts\/[\w-]+\.mjs\b|\bpnpm (?:check|lint|typecheck)\b/.test(
      bullet,
    );
  const bullets = text
    .replace(/^---[\s\S]*?^---$/m, "")
    .split(/\n(?=- )/)
    .filter((chunk) => chunk.startsWith("- "));
  return { rules: bullets.length, proseOnly: bullets.filter((bullet) => !held(bullet)).length };
}

/** Assignment problems, and the prose-only count across `.claude/rules/`. */
export function ruleTableProblems(root = ROOT, assignment = RULE_FILES, all = holders(root)) {
  const problems = [];
  const assigned = Object.values(assignment).flat();
  for (const holder of all.filter((h) => !assigned.includes(h.id))) {
    problems.push(
      `${holder.holder} belongs to no rule file; give its header \`@rule <file>\`, the one whose files it holds`,
    );
  }
  for (const id of assigned.filter((id) => !all.some((h) => h.id === id))) {
    problems.push(`the rule files name "${id}", which is no guard or GritQL rule`);
  }
  for (const name of Object.keys(assignment)) {
    if (!existsSync(path.join(root, ".claude/rules", `${name}.md`))) {
      problems.push(
        `scripts: an \`@rule ${name}\` line names .claude/rules/${name}.md, which does not exist`,
      );
    }
  }
  let proseOnly = 0;
  let total = 0;
  const rulesDir = path.join(root, ".claude/rules");
  for (const file of readdirSync(rulesDir).filter((f) => f.endsWith(".md"))) {
    const text = readFileSync(path.join(rulesDir, file), "utf8");
    for (const name of unknownHeldMarkers(text, all, (rel) => existsSync(path.join(root, rel)))) {
      problems.push(
        `.claude/rules/${file}: (held: ${name}) names no guard, GritQL rule or file; name the holder that refuses the break`,
      );
    }
    const counted = proseOnlyRules(text, all);
    proseOnly += counted.proseOnly;
    total += counted.rules;
  }
  return { problems, proseOnly, total };
}

/** @param {string[]} args */
function main([name]) {
  const all = holders();
  console.log(name ? renderTable(name, all) : renderPage(all));
  const { proseOnly, total } = ruleTableProblems(ROOT, RULE_FILES, all);
  console.log(`rule-tables: ${proseOnly} of ${total} hand-written rules name no machine holder`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
