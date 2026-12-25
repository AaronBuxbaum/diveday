// @guard voice
// @rule docs
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { OXFORD_EXEMPT_FILES, oxfordCommas } from "./voice/oxford.mjs";
import { housePhrases, implementationWords, inShapeScope, shapeTells } from "./voice/shapes.mjs";
import { BRITISH_PATTERN } from "./voice/spelling.mjs";

/**
 * The copy does not sound like a language model wrote it: the mechanical subset of
 * `docs/design/brand.md` ("What gives us away") that a regex can name without lying, held over
 * every message-bundle value per locale, over route `metadata` literals, and (spelling only)
 * over prose literals under `src/`. The tells: a prose em-dash, filler intensifiers, lead-ins,
 * the "not just" contrast, the staccato "No X. No Y." run, a straight apostrophe or quote,
 * three periods, British spelling, and four shapes on the public pages. A locale with no word
 * list fails. `docs/` is not scanned.
 *
 * A tell fails, and no comment excuses one. A place in the dive-site content keeps its own spelling: a British word
 * capitalized beside another capitalized word (Harbour Island).
 * `--report [prefix]` prints every hit.
 */

const ROOT = process.cwd();
export const LOCALES_DIR = "src/i18n/locales";

/** A spaced em-dash (or a double hyphen standing in for one); the en-dash is a range. */
const DASH_PATTERN = /\s(?:—|--)\s/g;

/** How many words on each side of a dash before it reads as two clauses. */
const CLAUSE_WORDS = 3;

/**
 * A span ICU MessageFormat treats as quoted, the only place a straight apostrophe survives. In
 * DOUBLE_OPTIONAL mode a `'` opens a literal only before `{`, `}` or `#`; a blanket
 * `'[^']*'` would swallow the text between two prose apostrophes.
 */
const ICU_QUOTED = /'[{}#][^']*'/g;

/**
 * Per-locale word rules, each a regex over the whole value; a locale in `src/i18n/locales/`
 * and not here fails the check. Contractions are written `['’]`, since the bundles spell the
 * apostrophe `’`.
 */
export const RULES = {
  "en-US": {
    filler:
      /\b(?:actually|genuinely|simply|quietly|truly|literally|seamless(?:ly)?|effortless(?:ly)?|elevates?d?|empower(?:s|ed|ing)?|streamlines?d?|leverages?d?|robust|delve|supercharge[sd]?|frictionless|hassle-free|world-class|cutting-edge|best-in-class|next-level|game-changer|revolutioni[sz]e\w*|transformative)\b/gi,
    leadIn:
      /\b(?:here['’]s (?:how|what|the|why|where)|here is (?:how|what|why)|the best part|let['’]s be honest|rest assured|look no further|say goodbye to|whether you['’]re|in today['’]s (?:world|market|landscape|economy|fast-paced)|at its core|it['’]s worth noting|the whole point|the thing is)\b/gi,
    notJust:
      /\b(?:isn['’]t just|is not just|aren['’]t just|not just\b|more than just|isn['’]t about|is not about|it['’]s not (?:a|an|about) [^.]{0,40}, it['’]s)\b/gi,
    staccato: /\b(?:No|Nothing|Never) [^.!?]{1,24}[.!?] (?:No|Nothing|Never)\b/g,
    spelling: BRITISH_PATTERN,
  },
  "es-ES": {
    filler:
      /\b(?:realmente|genuinamente|simplemente|sin esfuerzo|sin fricciones|potenciar|revolucionar?)\b/gi,
    leadIn: /\b(?:la mejor parte|di adiós a|hoy en día|en esencia|vale la pena señalar)\b/gi,
    notJust: /\b(?:no es solo|no se trata (?:solo )?de|más que (?:un|una) simple)\b/gi,
    staccato: /\b(?:Sin|Ni|Nada) [^.!?]{1,24}[.!?] (?:Sin|Ni|Nada)\b/g,
  },
};

/**
 * A dash is a tell when it sits inside running prose: a sentence terminator
 * anywhere in the value, or three or more words on each side of it.
 */
export function proseDashes(value) {
  const found = [];
  const hasSentence = /[.!?]/.test(value);
  DASH_PATTERN.lastIndex = 0;
  for (const match of value.matchAll(DASH_PATTERN)) {
    const left = value.slice(0, match.index).trim().split(/\s+/).filter(Boolean);
    const right = value
      .slice(match.index + match[0].length)
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (hasSentence || (left.length >= CLAUSE_WORDS && right.length >= CLAUSE_WORDS)) {
      const excerpt = `${left.slice(-3).join(" ")} — ${right.slice(0, 3).join(" ")}`;
      found.push({ rule: "em-dash", text: excerpt });
    }
  }
  return found;
}

/**
 * A straight apostrophe in prose is refused; `’` (U+2019) is the house form, because
 * Playwright matches the two as different strings. ICU-quoted spans are exempt (`'{depth18}'`).
 * Typography rules sit outside locale-specific `RULES` so every locale inherits them.
 */
export function straightApostrophes(value) {
  const found = [];
  const prose = value.replace(ICU_QUOTED, (span) => " ".repeat(span.length));
  for (let index = prose.indexOf("'"); index !== -1; index = prose.indexOf("'", index + 1)) {
    const before = prose.slice(0, index).split(/\s+/).filter(Boolean).slice(-2);
    const after = prose
      .slice(index + 1)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2);
    const excerpt = `${before.join(" ")}'${after.join(" ")}`.trim();
    found.push({ rule: "apostrophe", text: excerpt });
  }
  return found;
}

/** A straight double quote in prose is refused; use `“ ”` in every locale, Spanish included. */
export function straightDoubleQuotes(value) {
  const found = [];
  for (let index = value.indexOf('"'); index !== -1; index = value.indexOf('"', index + 1)) {
    const before = value.slice(0, index).split(/\s+/).filter(Boolean).slice(-2);
    const after = value
      .slice(index + 1)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2);
    found.push({ rule: "quote", text: `${before.join(" ")}"${after.join(" ")}`.trim() });
  }
  return found;
}

/** Refuse three periods in favor of the house ellipsis `…` (U+2026). */
export function threeDots(value) {
  const found = [];
  for (const match of value.matchAll(/\.{3}/g)) {
    const before = value.slice(0, match.index).split(/\s+/).filter(Boolean).slice(-2);
    const after = value
      .slice(match.index + 3)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2);
    found.push({ rule: "ellipsis", text: `${before.join(" ")}...${after.join(" ")}`.trim() });
  }
  return found;
}

/**
 * Refuse `!` and `¡` in `diver.json` and its `content/` sections. `notifications.whatsappTemplate.body`
 * is exempt because Meta reviews that registered template; `fallback.recap.reviewText` is a
 * sample diver's own typed review.
 */
export const EXCLAMATION_ALLOWLIST = new Set([
  "notifications.whatsappTemplate.body",
  "fallback.recap.reviewText",
]);

/** The bundle file the exclamation rule reads, with its `content/` sections. */
export const EXCLAMATION_BUNDLE = "diver.json";

/** DiveDay's own content, one section per file, composed into the diver bundle under the filename as key. */
export const CONTENT_DIR = "content";

export function exclamations(value, key = "") {
  if (EXCLAMATION_ALLOWLIST.has(key)) return [];
  const found = [];
  for (const match of value.matchAll(/[!¡]/g)) {
    const before = value.slice(0, match.index).split(/\s+/).filter(Boolean).slice(-2);
    const after = value
      .slice(match.index + 1)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2);
    const text = `${before.join(" ")}${match[0]}${after.join(" ")}`.trim();
    found.push({ rule: "exclamation", text });
  }
  return found;
}

/** Every tell in one bundle value; shape rules apply only to a key under `SHAPE_SCOPES`. */
export function findTells(value, locale, key = "") {
  const rules = RULES[locale];
  if (!rules) throw new Error(`no voice rules for locale ${locale}`);
  const found = [
    ...proseDashes(value),
    ...straightApostrophes(value),
    ...straightDoubleQuotes(value),
    ...threeDots(value),
    ...(inShapeScope(key) ? shapeTells(value) : []),
    ...implementationWords(value, locale, key),
    ...(locale === "en-US"
      ? oxfordCommas(value, key).map(({ rule, text }) => ({ rule, text }))
      : []),
  ];
  for (const [rule, pattern] of Object.entries(rules)) {
    pattern.lastIndex = 0;
    for (const match of value.matchAll(pattern)) found.push({ rule, text: match[0] });
  }
  return found;
}

function walkValues(node, prefix, visit) {
  if (typeof node === "string") {
    visit(prefix, node);
    return;
  }
  if (node && typeof node === "object") {
    for (const [key, child] of Object.entries(node)) {
      walkValues(child, prefix ? `${prefix}.${key}` : key, visit);
    }
  }
}

/** Where a route's own English literals live. */
export const APP_DIR = "src/app";

/** The block a route's metadata literals sit in, found by matching braces: a regex cannot tell `description:` there from a prop's. */
export function metadataBlocks(source) {
  const blocks = [];
  const declaration = /export\s+(?:const\s+metadata\b|(?:async\s+)?function\s+generateMetadata\b)/g;
  for (const match of source.matchAll(declaration)) {
    let index = source.indexOf("{", match.index);
    if (index === -1) continue;
    let depth = 0;
    const start = index;
    for (; index < source.length; index += 1) {
      const char = source[index];
      if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    blocks.push(source.slice(start, index + 1));
  }
  return blocks;
}

/** Static `title:` and `description:` literals inside a metadata block; a template with `${…}` is a shop's row or a translation, covered elsewhere. */
export function metadataStrings(source) {
  const found = [];
  const literal =
    /\b(title|description)\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`([^`$]*)`)/g;
  for (const block of metadataBlocks(source)) {
    for (const match of block.matchAll(literal)) {
      const raw = match[2] ?? match[3] ?? match[4];
      if (raw === undefined) continue;
      const value = raw.replace(/\\(.)/g, "$1");
      if (value.trim() === "") continue;
      found.push({ key: `metadata.${match[1]}`, value });
    }
  }
  return found;
}

/** Every `page.tsx`/`layout.tsx` under `src/app`, deepest last. */
async function routeFiles(relativeDirectory) {
  let entries;
  try {
    entries = await readdir(path.join(ROOT, relativeDirectory), { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    const relativePath = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) files.push(...(await routeFiles(relativePath)));
    else if (entry.name === "page.tsx" || entry.name === "layout.tsx") files.push(relativePath);
  }
  return files.sort();
}

/** Voice tells in route metadata, per route file, under the `en-US` rules (the `<head>` has no locale). */
export async function scanMetadata() {
  const counts = new Map();
  const details = new Map();
  for (const file of await routeFiles(APP_DIR)) {
    const source = await readFile(path.join(ROOT, file), "utf8");
    const hits = [];
    for (const { key, value } of metadataStrings(source)) {
      for (const tell of findTells(value, "en-US", key)) hits.push({ key, ...tell });
    }
    if (hits.length > 0) {
      counts.set(file, hits.length);
      details.set(file, hits);
    }
  }
  return { counts, details };
}

/** Where the rest of the English lives: course and site templates, seeds, exports. */
export const SOURCE_DIR = "src";

/**
 * The string literals in a TypeScript source, comments skipped, by a small tokenizer: a `//`
 * inside `"https://…"` is not a comment and a regex literal must not open a string. Template
 * literals are read up to their first `${`.
 */
export function stringLiterals(source) {
  const found = [];
  let index = 0;
  let previous = "";
  const regexMayStart = () =>
    previous === "" ||
    /[(,=:[!&|?{};+\-*%<>~^]$/.test(previous) ||
    /\b(?:return|typeof|case|in|of)$/.test(previous);
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "/" && next === "/") {
      index = source.indexOf("\n", index);
      if (index === -1) break;
      continue;
    }
    if (char === "/" && next === "*") {
      index = source.indexOf("*/", index + 2);
      if (index === -1) break;
      index += 2;
      continue;
    }
    if (char === "/" && regexMayStart()) {
      let inClass = false;
      index += 1;
      while (index < source.length && source[index] !== "\n") {
        const c = source[index];
        if (c === "\\") index += 1;
        else if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
        index += 1;
      }
      index += 1;
      previous = "/";
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      let end = index + 1;
      let value = "";
      while (end < source.length && source[end] !== char) {
        if (source[end] === "\\") {
          value += source[end + 1];
          end += 2;
          continue;
        }
        if (char !== "`" && source[end] === "\n") break;
        if (char === "`" && source[end] === "$" && source[end + 1] === "{") {
          let depth = 0;
          for (end += 1; end < source.length; end += 1) {
            if (source[end] === "{") depth += 1;
            else if (source[end] === "}") {
              depth -= 1;
              if (depth === 0) break;
            }
          }
          value += " ";
          end += 1;
          continue;
        }
        value += source[end];
        end += 1;
      }
      // A tagged template (`sql\`…\``) is a query or a class list, not prose.
      if (!(char === "`" && /[A-Za-z0-9_$]$/.test(previous))) found.push(value);
      index = end + 1;
      previous = "x";
      continue;
    }
    if (!/\s/.test(char)) {
      previous = /[A-Za-z0-9_$]/.test(char)
        ? (previous.match(/[A-Za-z0-9_$]*$/)?.[0] ?? "") + char
        : char;
    }
    index += 1;
  }
  return found;
}

const BRITISH_PLACES = ["Harbour Island", "Harbour Reef", "Grey Ghost"];

export function inAPlaceName(value, index) {
  return BRITISH_PLACES.some((place) => value.startsWith(place, index));
}

const PLACE_CONTENT = /^src\/content\/(?:dive-areas\.ts|dive-sites\/)/;

/**
 * British spellings in the prose literals of every non-test source file under `src/`, per
 * file. A literal with no whitespace is a name and is left alone; a route's metadata block is
 * skipped because `scanMetadata` reads it.
 */
export async function scanSourceSpelling() {
  const counts = new Map();
  const details = new Map();
  for (const file of await sourceFiles(SOURCE_DIR)) {
    let source = await readFile(path.join(ROOT, file), "utf8");
    for (const block of metadataBlocks(source)) source = source.replace(block, "");
    const hits = [];
    for (const value of stringLiterals(source)) {
      if (!/\s/.test(value.trim())) continue;
      for (const match of value.matchAll(BRITISH_PATTERN)) {
        if (PLACE_CONTENT.test(file) && inAPlaceName(value, match.index)) continue;
        hits.push({ key: "literal", rule: "spelling", text: match[0] });
      }
      for (const tell of OXFORD_EXEMPT_FILES.test(file) ? [] : oxfordCommas(value)) {
        hits.push({ key: "literal", rule: tell.rule, text: tell.text });
      }
    }
    if (hits.length > 0) {
      counts.set(file, hits.length);
      details.set(file, hits);
    }
  }
  return { counts, details };
}

/** Every non-test `.ts`/`.tsx` under a directory, bundles excluded. */
export async function sourceFiles(relativeDirectory) {
  const entries = await readdir(path.join(ROOT, relativeDirectory), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relativePath = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) {
      if (relativePath !== LOCALES_DIR) files.push(...(await sourceFiles(relativePath)));
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
    ) {
      files.push(relativePath);
    }
  }
  return files.sort();
}

async function bundleFiles(relativeDirectory) {
  let entries;
  try {
    entries = await readdir(path.join(ROOT, relativeDirectory), { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    const relativePath = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) files.push(...(await bundleFiles(relativePath)));
    else if (entry.name.endsWith(".json")) files.push(relativePath);
  }
  return files.sort();
}

export async function scanBundles() {
  const counts = new Map();
  const details = new Map();
  const locales = (await readdir(path.join(ROOT, LOCALES_DIR), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const locale of locales) {
    if (!RULES[locale]) {
      throw new Error(
        `${LOCALES_DIR}/${locale} has no voice rules — add a word list for it in scripts/check-voice.mjs`,
      );
    }
    const contentDir = path.join(LOCALES_DIR, locale, CONTENT_DIR);
    const diverFile = path.join(LOCALES_DIR, locale, EXCLAMATION_BUNDLE);
    // One bundle, as messages.ts composes it.
    const diverEntries = [];
    const record = (file, hits) => {
      if (hits.length === 0) return;
      counts.set(file, (counts.get(file) ?? 0) + hits.length);
      details.set(file, [...(details.get(file) ?? []), ...hits]);
    };
    for (const file of await bundleFiles(path.join(LOCALES_DIR, locale))) {
      const bundle = JSON.parse(await readFile(path.join(ROOT, file), "utf8"));
      const hits = [];
      const entries = [];
      const content = path.dirname(file) === contentDir;
      const diverBundle = content || file === diverFile;
      const prefix = content ? path.basename(file, ".json") : "";
      walkValues(bundle, prefix, (key, value) => {
        entries.push({ key, value });
        for (const tell of findTells(value, locale, key)) hits.push({ key, ...tell });
        if (diverBundle) for (const tell of exclamations(value, key)) hits.push({ key, ...tell });
      });
      if (diverBundle) diverEntries.push(...entries);
      else hits.push(...housePhrases(entries, locale));
      record(file, hits);
    }
    record(diverFile, housePhrases(diverEntries, locale));
  }
  return { counts, details };
}

export function judgeVoice(counts, details) {
  const sample = (file) =>
    details
      .get(file)
      .slice(0, 5)
      .map((hit) => `\n    ${hit.key}  [${hit.rule}]  ${hit.text}`)
      .join("");
  return [...counts].map(([file, count]) => `${file}: ${count} voice tell(s).${sample(file)}`);
}

async function main() {
  const bundles = await scanBundles();
  const metadata = await scanMetadata();
  const literals = await scanSourceSpelling();
  // A route file's metadata and literal counts add up.
  const counts = new Map(bundles.counts);
  const details = new Map(bundles.details);
  for (const scan of [metadata, literals]) {
    for (const [file, count] of scan.counts) {
      counts.set(file, (counts.get(file) ?? 0) + count);
      details.set(file, [...(details.get(file) ?? []), ...scan.details.get(file)]);
    }
  }

  const reportIndex = process.argv.indexOf("--report");
  if (reportIndex !== -1) {
    const prefix = process.argv[reportIndex + 1] ?? "";
    let shown = 0;
    for (const [file, hits] of [...details.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (!file.startsWith(prefix)) continue;
      console.log(`\n${file} (${hits.length})`);
      for (const hit of hits) console.log(`  ${hit.key}\t${hit.rule}\t${hit.text}`);
      shown += hits.length;
    }
    console.log(
      `\n${shown} voice tells under "${prefix || `${LOCALES_DIR}, ${APP_DIR} metadata and ${SOURCE_DIR} literals`}"`,
    );
    process.exit(0);
  }

  const violations = judgeVoice(counts, details);

  if (violations.length > 0) {
    console.error(`Voice violations:\n${violations.map((v) => `- ${v}`).join("\n")}`);
    console.error(
      'A prose em-dash becomes a full stop, a comma or a colon; an intensifier is deleted; a lead-in is deleted; a \'not just X\' contrast states the thing; an apostrophe is ’ (U+2019), never \' — the ICU-quoted `\'{depth18}\'` markers are the only exception; quotation marks are “ ”, never ", with no exception, since " means nothing to ICU. A British spelling takes its American form (colour → color, cancelled → canceled, grey → gray). A mirrored pair keeps one of its halves; an anaphoric triplet becomes a list of however many things are true; a tag sentence joins the sentence before it or goes; a house phrase on three pages is reworded on two of them, or joins HOUSE_PHRASE_ALLOWLIST only when it is the name of a thing. A public page says what happens, not how: no sync, cache, fail-closed or offline-first, and "encrypted" only where ENCRYPTION_ALLOWLIST names the key. The full list and the reasoning: docs/design/brand.md, "What gives us away". `node scripts/check-voice.mjs --report <file>` lists every hit.',
    );
    process.exit(1);
  }

  console.log("voice: no tells (message bundles, route metadata and source literals)");
}

if (import.meta.main) await main();
