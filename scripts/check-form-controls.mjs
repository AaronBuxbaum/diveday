import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";

/** A control named only by its placeholder, and a raw submit button in a server-action form, are refused because axe cannot see either.
 *
 * @guard form-controls
 * @rule surfaces
 */

const ROOT = process.cwd();
const ROOTS = ["src/app", "src/components", "src/features"];
const OPT_OUT = "diveday:allow-raw-submit:";

/** Blanks block comments and whole-line `//` comments, keeping every newline in place. */
export function blankComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
    .replace(/^[ \t]*\/\/.*$/gm, (line) => " ".repeat(line.length));
}

/** The index of the `>` that closes the tag opened at `start`, skipping braces. */
function tagEnd(source, start) {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (char === "{") depth++;
    else if (char === "}") depth--;
    else if (char === ">" && depth === 0) return i;
  }
  return source.length - 1;
}

const lineOf = (source, index) => source.slice(0, index).split("\n").length;

/** The innermost element named by `open` still unclosed at `index`, or `undefined`. */
function innermostOpen(source, index, open, close) {
  const stack = [];
  for (const match of source.slice(0, index).matchAll(new RegExp(`${open}|${close}`, "g"))) {
    if (new RegExp(`^${open}$`).test(match[0])) stack.push(match.index);
    else stack.pop();
  }
  return stack.at(-1);
}

const CONTROL = /<(?:input|select|textarea|ForgivingInput|DateField)\b/;
const NAMED = /\saria-label(?:ledby)?=|\sid=|\{\.\.\./;

/** `<input>` and `<textarea>` elements whose only name is their `placeholder`, by line. */
export function placeholderOnlyControls(raw) {
  const source = blankComments(raw);
  const lines = [];
  for (const match of source.matchAll(/<(?:input|textarea)\b/g)) {
    const tag = source.slice(match.index, tagEnd(source, match.index) + 1);
    if (!/\splaceholder=/.test(tag) || NAMED.test(tag) || /type="hidden"/.test(tag)) continue;
    const wrapper = innermostOpen(source, match.index, "<(?:Field|label)\\b", "</(?:Field|label)>");
    const labelled = wrapper !== undefined && !CONTROL.test(source.slice(wrapper + 1, match.index));
    if (!labelled) lines.push(lineOf(source, match.index));
  }
  return lines;
}

/** Raw submit buttons inside a form that posts to an action, by line. */
export function rawSubmits(raw) {
  const source = blankComments(raw);
  const rawLines = raw.split("\n");
  const lines = [];
  for (const match of source.matchAll(/<button\b/g)) {
    const tag = source.slice(match.index, tagEnd(source, match.index) + 1);
    if (!/\stype="submit"/.test(tag) || /\sdisabled[=\s>]/.test(tag)) continue;
    const form = innermostOpen(source, match.index, "<form\\b", "</form>");
    if (form === undefined) continue;
    const formTag = source.slice(form, tagEnd(source, form) + 1);
    if (!/\saction=\{/.test(formTag) || /\smethod="get"/i.test(formTag)) continue;
    const line = lineOf(source, match.index);
    const nearby = rawLines.slice(Math.max(0, line - 4), line).join("\n");
    if (nearby.includes(OPT_OUT)) continue;
    lines.push(line);
  }
  return lines;
}

/** Every violation in one file, as sentences. */
export function violationsIn(file, source) {
  return [
    ...placeholderOnlyControls(source).map(
      (line) =>
        `${file}:${line}: a control named only by its placeholder. Give it an aria-label from the bundle, or make it the first control inside its <Field>.`,
    ),
    ...rawSubmits(source).map(
      (line) =>
        `${file}:${line}: a raw submit button in a form that posts to an action. Use SubmitButton (name and value pass through), or say \`${OPT_OUT} <why>\`.`,
    ),
  ];
}

const listDirectory = (relative) => readdir(path.join(ROOT, relative), { withFileTypes: true });

export async function main() {
  const violations = [];
  let scanned = 0;
  for (const root of ROOTS) {
    for (const file of await filesUnder(
      root,
      listDirectory,
      (relative) =>
        path.extname(relative) === ".tsx" && !path.basename(relative).includes(".test."),
    )) {
      scanned++;
      const source = await readFile(path.join(ROOT, file), "utf8");
      violations.push(...violationsIn(file.split(path.sep).join("/"), source));
    }
  }
  if (violations.length > 0) {
    console.error(`form-controls violations:\n${violations.map((v) => `- ${v}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `form-controls: ${scanned} files, every control named and every action submit guarded`,
  );
}

if (import.meta.main) await main();
