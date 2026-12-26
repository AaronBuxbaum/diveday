#!/usr/bin/env node
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

/**
 * A message the app asks for unformatted, with `.raw("key")`, is a plain template: it resolves,
 * it carries no ICU argument type in any locale and no ICU-escaped brace, and a message that names
 * an argument is never formatted with no values.
 *
 * `.raw()` hands the template to `fill()`, which replaces a bare `{name}` and nothing else, so an
 * ICU plural, select, date or number reaches the screen as source, and an escaped `'{depth18}'`
 * keeps its quotes. A `t("some.key")` call with no values on a message that names an argument
 * throws `FORMATTING_ERROR` outside production and prints the template in it. The bundles are read
 * the way `src/i18n/messages.ts` and `staff-messages.ts` compose them.
 *
 * @guard raw-messages
 * @rule i18n
 */

const GUARD = "raw-messages";
const LOCALES = "src/i18n/locales";
const DEFAULT_LOCALE = "en-US";
const SOURCE = /\.tsx?$/;
const TEST = /\.test\.tsx?$/;

/** `.raw("some.key")`, also when the formatter broke it over lines with a trailing comma. */
export const RAW_CALL = /\.raw\(\s*"([a-zA-Z][\w.]*)"\s*,?\s*\)/g;
export const RAW_TEMPLATE = /\.raw\(\s*`([a-zA-Z]\w*(?:\.\w*)+)\$\{(?:[^`\\]|\\.)*`\s*,?\s*\)/g;
/** A call whose whole argument list is keys, with any receiver; `.raw` receivers are the rule above. */
export const KEYS_ONLY_CALL =
  /\b([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\(\s*([^(),`]*?)\s*,?\s*\)/g;
const DOTTED_KEY = /"([a-zA-Z][\w]*(?:\.[\w]+)+)"/g;
/** An ICU argument carrying a type: `{n, plural, …}`, `{when, date, short}`, `{amount, number}`. */
const ICU_ARGUMENT_TYPE = /\{\s*\w+\s*,\s*\w/;

/** Whether a message names an argument, once ICU-quoted segments (`'{`, `'}`, `'#`) are dropped. */
export function namesAnArgument(message) {
  return /\{\s*\w/.test(message.replace(/'[{}#][^']*'/g, ""));
}

/** Every leaf as `dotted.path` -> message. */
export function flatten(node, prefix = "") {
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    const dotted = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object") Object.assign(out, flatten(value, dotted));
    else out[dotted] = String(value);
  }
  return out;
}

function lineOf(source, index) {
  return source.slice(0, index).split("\n").length;
}

/** Every key a pattern yields in `files`, as key -> `file:line` sites. */
function callSites(files, pattern, keysIn) {
  const found = new Map();
  for (const [file, source] of files) {
    for (const match of source.matchAll(pattern)) {
      for (const key of keysIn(match)) {
        found.set(key, [...(found.get(key) ?? []), `${file}:${lineOf(source, match.index)}`]);
      }
    }
  }
  return found;
}

const rawKey = (match) => [match[1]];
const templateHead = (match) => [match[1]];

function rawSites(files, english) {
  const sites = callSites(files, RAW_CALL, rawKey);
  const unmatched = [];
  const keys = [...new Set([...Object.keys(english.diver), ...Object.keys(english.staff)])];
  for (const [head, where] of callSites(files, RAW_TEMPLATE, templateHead)) {
    const under = keys.filter((key) => key.startsWith(head));
    if (under.length === 0) unmatched.push([head, where]);
    for (const key of under) sites.set(key, [...(sites.get(key) ?? []), ...where]);
  }
  return { sites, unmatched };
}

const formattedKeys = (match) =>
  match[1].endsWith(".raw") ? [] : [...match[2].matchAll(DOTTED_KEY)].map((key) => key[1]);

/**
 * @param {{ files: [string, string][], messages: Record<string, { diver: Record<string, string>, staff: Record<string, string> }> }} input
 *   `files`: every `.ts`/`.tsx` under `src` outside the bundles, tests included; `messages`: each
 *   locale's flattened bundles.
 */
export function rawMessageProblems({ files, messages }) {
  const problems = [];
  const app = files.filter(([file]) => !TEST.test(file));
  if (files.length === 0) problems.push("no source file was read, so nothing was checked");
  const english = messages[DEFAULT_LOCALE];
  const { sites, unmatched } = rawSites(app, english);
  for (const [head, where] of unmatched)
    problems.push(
      `${where.join(", ")}: .raw(\`${head}\${…}\`) matches no key in any ${DEFAULT_LOCALE} bundle`,
    );
  const messageOf = (bundles, key) => [
    ["diver", bundles.diver[key]],
    ["staff", bundles.staff[key]],
  ];
  for (const [key, where] of sites) {
    if (!(key in english.diver) && !(key in english.staff))
      problems.push(`${where.join(", ")}: .raw("${key}") resolves in no ${DEFAULT_LOCALE} bundle`);
  }
  for (const [locale, bundles] of Object.entries(messages)) {
    for (const [key, where] of sites) {
      for (const [which, message] of messageOf(bundles, key)) {
        if (message !== undefined && ICU_ARGUMENT_TYPE.test(message))
          problems.push(
            `${where.join(", ")}: ${locale} ${which}.${key} is read raw but carries an ICU argument type, which fill() prints as source: ${message}`,
          );
      }
    }
  }
  const escaped = new Set();
  for (const bundle of Object.values(english)) {
    for (const [key, message] of Object.entries(bundle))
      if (message.includes("'{")) escaped.add(key);
  }
  for (const [key, where] of rawSites(files, english).sites) {
    if (escaped.has(key))
      problems.push(
        `${where.join(", ")}: .raw("${key}") skips ICU unescaping, so its quoted braces reach the screen; use t()`,
      );
  }
  for (const [key, where] of callSites(app, KEYS_ONLY_CALL, formattedKeys)) {
    for (const [which, message] of messageOf(english, key)) {
      if (message !== undefined && namesAnArgument(message))
        problems.push(
          `${where.join(", ")}: ${which}.${key} names an argument but is formatted with no values: ${message}`,
        );
    }
  }
  return problems;
}

async function jsonIn(directory) {
  const out = {};
  for (const name of (await readdir(directory)).filter((n) => n.endsWith(".json")).sort()) {
    out[name.replace(/\.json$/, "")] = JSON.parse(
      await readFile(path.join(directory, name), "utf8"),
    );
  }
  return out;
}

/** Each locale's diver and staff bundles, composed as the two message modules compose them. */
export async function loadMessages(root) {
  const messages = {};
  for (const locale of (await readdir(path.join(root, LOCALES), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)) {
    const dir = path.join(root, LOCALES, locale);
    const words = JSON.parse(await readFile(path.join(dir, "words.json"), "utf8"));
    const diver = {
      ...JSON.parse(await readFile(path.join(dir, "diver.json"), "utf8")),
      ...(await jsonIn(path.join(dir, "content"))),
      words,
    };
    const staff = { ...(await jsonIn(path.join(dir, "staff"))), words };
    messages[locale] = { diver: flatten(diver), staff: flatten(staff) };
  }
  return messages;
}

async function sourceFiles(root, dir = "src") {
  const out = [];
  for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
    const relative = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "locales") out.push(...(await sourceFiles(root, relative)));
    } else if (SOURCE.test(entry.name)) {
      out.push([relative, await readFile(path.join(root, relative), "utf8")]);
    }
  }
  return out;
}

async function main() {
  const root = process.cwd();
  const problems = rawMessageProblems({
    files: await sourceFiles(root),
    messages: await loadMessages(root),
  });
  if (problems.length > 0) {
    console.error(`${GUARD}:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`${GUARD}: every .raw() message is a plain template, and no argument goes unfed`);
}

if (import.meta.main) await main();
