import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { filesUnder } from "./files-under.mjs";

/**
 * Every staff `?notice=` code that tsc cannot see is spelled one way: lower-case kebab,
 * `/^[a-z0-9-]+$/`. A code with no matching key on the destination page renders no banner.
 *
 * tsc holds the emitters: `noticeUrl`'s second argument, and every helper that forwards to it
 * through `NoticeArg` (src/lib/platform/staff-notices.ts); the `noticeParam` lint rule refuses a
 * hand-built notice param anywhere in src. This scan reads what no type reaches:
 *
 * 1. **`notice=<literal>`** in source, tests and e2e URLs. An interpolated `notice=${…}` is a
 *    runtime value that `noticeCode` normalises.
 * 2. **`notice === "<literal>"`**, the reader side, on an identifier ending in `notice`.
 * 3. **A notice map's keys**: the map passed to `noticeFromParam`, or an object typed
 *    `NoticeTone`/`FormNotice` whose every value has a `tone` and a `key`.
 *
 * @guard notice-codes
 * @rule surfaces
 */

const ROOT = process.cwd();
const guardedRoots = ["src", "e2e", "scripts"];
const sourceExtensions = new Set([".ts", ".tsx", ".mjs"]);
const NOTICE_CODE_PATTERN = /^[a-z0-9-]+$/;

/**
 * This file necessarily contains every shape it refuses, as prose and as test
 * fixtures. It is the rule, not a call site.
 */
const allowed = new Set([
  path.normalize("scripts/check-notice-codes.mjs"),
  path.normalize("scripts/check-notice-codes.test.mjs"),
]);

async function walk(relativeDirectory) {
  return filesUnder(
    relativeDirectory,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (_relativePath, entry) => sourceExtensions.has(path.extname(entry.name)),
  );
}

/**
 * A `notice=` whose value is written out rather than interpolated.
 *
 * The value must open with a word character, which is what separates a code
 * from the several non-codes that share the spelling: `notice={pageNotice}` (a
 * JSX prop), `notice=${outcome.reason}` (interpolated — normalised by
 * `noticeCode` at the one door instead), `?notice=<code>` and `?notice=%s`
 * (prose and a test title), and a bare `?notice=`, which is how the docs refer
 * to the pattern itself. None of those has a literal in it to hold to anything.
 */
const literalNoticeParam = /notice=(\w[\w-]*)/g;

/**
 * `notice === "<code>"` and its negation — a page asking which code it got.
 *
 * Deliberately anchored on an identifier *ending* in `notice` (`notice`,
 * `noticeKey`, `builderNotice`, `query.notice`, `reviewParam` is out of scope
 * by design) rather than any comparison anywhere: a bare `=== "some_code"`
 * would sweep in every unrelated enum in the tree.
 */
const noticeComparison = /\b\w*[Nn]otice\s*[!=]==\s*(["'])([^"']*)\1/g;

/** 1-based line number of an offset, for the report. */
function lineAt(contents, index) {
  return contents.slice(0, index).split("\n").length;
}

/**
 * The arguments of one call, split at its **top-level** commas.
 *
 * A regex cannot do this: an argument is routinely a nested call with its own
 * commas and parens (`noticeUrl(shopPath(slug, "orders"), "…")`), a template
 * literal, or an object. So this walks from the call's opening paren tracking
 * bracket depth and string state, and answers `null` on an unbalanced call —
 * saying nothing rather than guessing, which is the standing trade in this file.
 */
function callArguments(contents, at) {
  const args = [];
  let depth = 1;
  let quote = null;
  let start = at;
  for (let index = at; index < contents.length; index += 1) {
    const character = contents[index];
    if (quote) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
    } else if ("([{".includes(character)) {
      depth += 1;
    } else if (")]}".includes(character)) {
      depth -= 1;
      if (depth === 0) {
        args.push({ text: contents.slice(start, index), index: start });
        return args;
      }
    } else if (character === "," && depth === 1) {
      args.push({ text: contents.slice(start, index), index: start });
      start = index + 1;
    }
  }
  return null;
}

/**
 * Every notice code one file spells out, with the line and the shape it was
 * written in.
 */
export function findNoticeCodes(contents) {
  const found = [];
  contents.split("\n").forEach((line, index) => {
    for (const match of line.matchAll(literalNoticeParam)) {
      found.push({ code: match[1], line: index + 1, shape: `?notice=${match[1]}` });
    }
    for (const match of line.matchAll(noticeComparison)) {
      found.push({ code: match[2], line: index + 1, shape: `notice === "${match[2]}"` });
    }
  });
  return found;
}

/**
 * The top-level keys of the object literal whose `{` is at `open`, with the
 * offset of each and the text of its value. A spread, a computed key and a
 * method are skipped rather than guessed at; an unbalanced literal answers
 * `null`, the same trade `callArguments` makes.
 */
function objectEntries(contents, open) {
  const chunks = callArguments(contents, open + 1);
  if (!chunks) return null;
  const entries = [];
  for (const chunk of chunks) {
    const match = /^\s*(?:(["'])([^"'\n]*)\1|([A-Za-z_$][\w$]*))\s*:/.exec(chunk.text);
    if (!match) continue;
    entries.push({
      key: match[2] ?? match[3],
      index: chunk.index + match[0].search(/\S/),
      value: chunk.text.slice(match[0].length),
    });
  }
  return entries;
}

/** `const NAME = {`, `const NAME: Record<…> = {` and `… = {` with `satisfies` after. */
const OBJECT_DECLARATION = /\b(?:const|let)\s+(\w+)\s*(?::[^=]*)?=\s*\{/g;

/** A value shaped like a notice definition: an object with a `tone` and a `key`. */
const isNoticeDefinition = (value) =>
  /^\s*\{/.test(value) && /\btone\s*:/.test(value) && /\bkey\s*:/.test(value);

/**
 * The keys of every notice map in one file — the destination half of the pair.
 * The emitter half is spelled by `noticeUrl`, which writes every code kebab; a
 * map keyed any other way (`"import-no_gear_column"`) matches nothing, and the
 * page renders no banner at all.
 *
 * A map is found two ways. Exactly: the identifier passed as the second
 * argument of `noticeFromParam(…)`, resolved to its object literal in the same
 * file. By shape, for a map read some other way: an object literal declared
 * with a `NoticeTone` or `FormNotice` type whose every value is an object with
 * a `tone` and a `key`. The type is part of the shape because `{ tone, key }`
 * alone is also a badge: the blow-out page's `MESSAGE_BADGE` is keyed by a
 * delivery status (`no_email`) in a `BadgeTone`, and is not a notice map. Never
 * by key spelling, which is the whole trap: `src/features/day/today/today.ts`,
 * `src/i18n/card-labels.ts` and several more hold domain-enum maps keyed in
 * snake_case on purpose. A map declared in another file, or built at runtime,
 * is out of reach of a per-file scan and goes unjudged.
 */
export function findNoticeMapKeys(contents) {
  const passed = new Set();
  for (const match of contents.matchAll(/\bnoticeFromParam\s*\(/g)) {
    const args = callArguments(contents, match.index + match[0].length);
    const name = /^\s*(\w+)\s*$/.exec(args?.[1]?.text ?? "");
    if (name) passed.add(name[1]);
  }
  const found = [];
  for (const match of contents.matchAll(OBJECT_DECLARATION)) {
    const entries = objectEntries(contents, match.index + match[0].length - 1);
    if (!entries || entries.length === 0) continue;
    const typedAsNotice = /\b(?:NoticeTone|FormNotice)\b/.test(match[0]);
    const isMap =
      passed.has(match[1]) ||
      (typedAsNotice && entries.every((entry) => isNoticeDefinition(entry.value)));
    if (!isMap) continue;
    for (const entry of entries) {
      found.push({
        code: entry.key,
        line: lineAt(contents, entry.index),
        shape: `${match[1]}["${entry.key}"] (a notice map key)`,
      });
    }
  }
  return found;
}

/** The codes in one file that are not in the one canonical spelling. */
export function findNoticeCodeViolations(contents) {
  return [...findNoticeCodes(contents), ...findNoticeMapKeys(contents)].filter(
    ({ code }) => !NOTICE_CODE_PATTERN.test(code),
  );
}

// Imported by the test, which must not run the scan or exit the process.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = [];
  for (const root of guardedRoots) {
    for (const file of await walk(root)) {
      if (allowed.has(path.normalize(file))) continue;
      const contents = await readFile(path.join(ROOT, file), "utf8");
      for (const { line, shape } of findNoticeCodeViolations(contents)) {
        violations.push(`${file}:${line}: ${shape}`);
      }
    }
  }

  if (violations.length > 0) {
    console.error(
      `Notice codes that are not lower-case kebab:\n${violations.map((v) => `- ${v}`).join("\n")}`,
    );
    console.error(
      "Rename the code to kebab-case (`not_authorized` -> `not-authorized`) at BOTH ends: the emitter, and every destination page's `Record<code, …>` notice map that resolves it. Grep the code before and after — a map entry left behind renders no banner at all, which looks exactly like a dead link and fails nothing.",
    );
    console.error(
      "Build the URL with `noticeUrl(path, code, extra?)` from src/lib/platform/staff-notices.ts rather than a template string; it encodes the value and normalises the casing of a runtime `result.reason` for you.",
    );
    process.exit(1);
  }

  console.log("notice-codes: every literal ?notice= code is lower-case kebab");
}
