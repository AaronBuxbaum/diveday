#!/usr/bin/env node
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

/**
 * Each `localFont` call in `src/app/_fonts/fonts.ts` declares the family its constant names, every
 * font variable `globals.css` reads belongs to the call named for its family, every file a call
 * loads is committed, and the symbols subset holds exactly the product glyphs the copy uses.
 *
 * `next/font/local` writes a call's CSS variable from the constant's name, whatever family the call
 * declares, so a mismatch paints every word in the fallback and nothing fails until the pixels do.
 *
 * @guard font-faces
 * @rule surfaces
 */

const GUARD = "font-faces";
const FONTS_DIR = "src/app/_fonts";
const FONTS = `${FONTS_DIR}/fonts.ts`;
const STYLESHEET = "src/app/globals.css";
const FONT_VARIABLES = [
  "--font-atkinson",
  "--font-noto-symbols",
  "--font-plex-mono",
  "--font-plex-sans",
];
/** The product glyphs the symbols subset loads. */
export const PRODUCT_SYMBOLS = "⌘▾◆◇●◐★☑⚠✓";
/** Glyphs in the symbol ranges that other faces or the platform already draw. */
export const OTHER_FACES = "←↑→↓↔↗↵−≈≤⋯⏳ⓘ✅❌";

export function fontCalls(source) {
  return [...source.matchAll(/const (\w+) = localFont\(\{([\s\S]*?)\n\}\);/g)].map(
    ([, name, body]) => ({
      name,
      family: body.match(/prop: "font-family", value: "([^"]+)"/)?.[1],
      variable: body.match(/variable: "([^"]+)"/)?.[1],
      files: [...body.matchAll(/path: "\.\/([^"]+)"/g)].map(([, file]) => file),
    }),
  );
}

const productRange = [...PRODUCT_SYMBOLS]
  .map((glyph) => `U+${glyph.codePointAt(0)?.toString(16).toUpperCase()}`)
  .join(", ");

const inSymbolRanges = (point) =>
  (point >= 0x20dd && point <= 0x20e4) ||
  (point >= 0x2150 && point <= 0x2bff) ||
  (point >= 0x4dc0 && point <= 0x4dff);

/** The text a reader sees from one copy file: a bundle's values, or a component's `\u` escapes read. */
function readableText(file, raw) {
  return file.endsWith(".json")
    ? JSON.stringify(JSON.parse(raw))
    : raw.replace(/\\u([0-9a-f]{4})/gi, (_, point) =>
        String.fromCodePoint(Number.parseInt(point, 16)),
      );
}

/**
 * @param {{ fonts: string, stylesheet: string, committed: (file: string) => boolean, copy: [string, string][] }} input
 */
export function fontProblems({ fonts, stylesheet, committed, copy }) {
  const problems = [];
  const calls = fontCalls(fonts);
  if (calls.length === 0) problems.push(`${FONTS}: no localFont call found; the scan is broken`);
  const names = new Set(calls.map((call) => call.name));
  for (const call of calls) {
    if (!names.has(call.family))
      problems.push(
        `${FONTS}: ${call.name} declares ${call.family}, which no constant is named for`,
      );
    for (const file of call.files)
      if (!committed(file))
        problems.push(`${FONTS}: ${call.name} loads ./${file}, which is not committed`);
  }
  const read = [
    ...new Set(
      [...stylesheet.matchAll(/var\((--font-(?:plex|atkinson|noto)[\w-]*)\)/g)].map((m) => m[1]),
    ),
  ].sort();
  if (JSON.stringify(read) !== JSON.stringify(FONT_VARIABLES))
    problems.push(`${STYLESHEET} reads ${read.join(", ")}; expected ${FONT_VARIABLES.join(", ")}`);
  for (const variable of read) {
    const owner = calls.find((call) => call.variable === variable);
    if (owner?.family !== owner?.name || owner === undefined)
      problems.push(`${STYLESHEET} reads ${variable}, which no call named for its family writes`);
  }
  const symbolsCall = fonts.split("const notoSymbolsSymbols =")[1]?.split("\n});")[0] ?? "";
  if (!symbolsCall.includes(`"${productRange}"`))
    problems.push(`${FONTS}: notoSymbolsSymbols does not load exactly "${productRange}"`);
  for (const [file, raw] of copy) {
    for (const glyph of readableText(file, raw)) {
      const point = glyph.codePointAt(0) ?? 0;
      if (inSymbolRanges(point) && !(PRODUCT_SYMBOLS + OTHER_FACES).includes(glyph))
        problems.push(
          `${file}: ${glyph} U+${point.toString(16)} is in no loaded symbol face; subset it and re-verify the binary, or use a glyph that is`,
        );
    }
  }
  return problems;
}

function main() {
  const root = process.cwd();
  const read = (file) => readFileSync(path.join(root, file), "utf8");
  const copy = globSync(["src/i18n/locales/**/*.json", "src/**/*.tsx"], { cwd: root })
    .sort()
    .map(/** @returns {[string, string]} */ (file) => [file, read(file)]);
  const problems = fontProblems({
    fonts: read(FONTS),
    stylesheet: read(STYLESHEET),
    committed: (file) => existsSync(path.join(root, FONTS_DIR, file)),
    copy,
  });
  if (problems.length > 0) {
    console.error(`${GUARD}:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`${GUARD}: every face, variable and product symbol is loaded where it is read`);
}

if (import.meta.main) main();
