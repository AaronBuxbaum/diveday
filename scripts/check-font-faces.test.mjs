import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fontCalls, fontProblems } from "./check-font-faces.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
const REAL = {
  fonts: read("src/app/_fonts/fonts.ts"),
  stylesheet: read("src/app/globals.css"),
  committed: (file) => existsSync(path.join(ROOT, "src/app/_fonts", file)),
  copy: [["src/components/Star.tsx", 'const s = "★ ✓ → \\u2713";']],
};

/** `REAL[key]` with `from` replaced by `to`; a `from` the file no longer holds fails the test. */
function edited(key, from, to) {
  expect(REAL[key], `${key} still holds ${JSON.stringify(from)}`).toContain(from);
  return { ...REAL, [key]: REAL[key].replace(from, to) };
}

describe("fontProblems", () => {
  it("leaves the real fonts, stylesheet and loaded glyphs alone", () => {
    expect(fontCalls(REAL.fonts).length).toBeGreaterThan(3);
    expect(fontProblems(REAL)).toEqual([]);
  });

  it("refuses a subset call that declares a family no constant is named for", () => {
    const [plexLatinExt] = fontCalls(REAL.fonts).filter((call) => call.family === "plexSans");
    expect(plexLatinExt).toBeDefined();
    const found = fontProblems(
      edited(
        "fonts",
        'prop: "font-family", value: "plexSans"',
        'prop: "font-family", value: "IBM Plex Sans"',
      ),
    );
    expect(found.join("\n")).toContain("declares IBM Plex Sans, which no constant is named for");
  });

  it("refuses a variable globals.css reads that no family-named call writes, and a new one", () => {
    expect(
      fontProblems(
        edited("fonts", 'variable: "--font-plex-mono",', 'variable: "--font-mono",'),
      ).join("\n"),
    ).toContain("reads --font-plex-mono, which no call named for its family writes");
    expect(
      fontProblems({
        ...REAL,
        stylesheet: `${REAL.stylesheet}\n.x { font-family: var(--font-noto-emoji); }`,
      })[0],
    ).toMatch(/reads .*--font-noto-emoji.*; expected/);
  });

  it("refuses a file a call loads that is not committed", () => {
    expect(fontProblems({ ...REAL, committed: () => false }).join("\n")).toMatch(
      /loads \.\/.*\.woff2, which is not committed/,
    );
  });

  it("refuses a symbols subset that drifts from the product glyphs", () => {
    expect(fontProblems(edited("fonts", "U+2318, ", "")).join("\n")).toContain(
      "notoSymbolsSymbols does not load exactly",
    );
  });

  it("refuses a symbol no loaded face draws, in copy or escaped in a component", () => {
    const found = fontProblems({
      ...REAL,
      copy: [
        ["src/i18n/locales/en-US/diver.json", '{"a": "Sunny ☀"}'],
        ["src/components/Sun.tsx", 'const s = "\\u2602";'],
      ],
    });
    expect(found).toEqual([
      "src/i18n/locales/en-US/diver.json: ☀ U+2600 is in no loaded symbol face; subset it and re-verify the binary, or use a glyph that is",
      "src/components/Sun.tsx: ☂ U+2602 is in no loaded symbol face; subset it and re-verify the binary, or use a glyph that is",
    ]);
  });
});
