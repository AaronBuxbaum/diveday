import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  boatPaletteProblems,
  nightPaletteProblems,
  paletteProblems,
  STYLESHEET,
  textContrastProblems,
} from "./check-palette.mjs";

const REAL = readFileSync(path.join(import.meta.dirname, "..", STYLESHEET), "utf8");

/** `REAL` with the occurrence of `from` after `after` replaced by `to`. */
function edited(from, to, after = "") {
  const start = REAL.indexOf(after);
  const at = REAL.indexOf(from, start);
  expect(start, `globals.css still holds ${JSON.stringify(after)}`).toBeGreaterThan(-1);
  expect(at, `globals.css still holds ${JSON.stringify(from)}`).toBeGreaterThan(-1);
  return REAL.slice(0, at) + to + REAL.slice(at + from.length);
}

const DARK = "@media (prefers-color-scheme: dark) {\n  :root {";
const BOAT_DAY = ":root.boat-mode,\n.boat-mode {";
const BOAT_NIGHT = "@media (prefers-color-scheme: dark) {\n  :root.boat-mode,";

describe("the real palettes", () => {
  it("clear every contrast", () => {
    expect(paletteProblems(REAL)).toEqual([]);
  });
});

describe("textContrastProblems", () => {
  it("refuses a day ink under AA on a surface, naming the scheme and the pair", () => {
    const found = textContrastProblems(edited("--muted: #56636b;", "--muted: #a0a8ad;"));
    expect(found.join("\n")).toContain("[text-contrast] light: --muted on --surface");
  });

  it("refuses a night ink under AA, and an empty date mask that reads it", () => {
    const found = textContrastProblems(edited("--muted: #97a7b1;", "--muted: #3a4650;", DARK));
    expect(found.join("\n")).toContain("dark: --muted on --surface");
    expect(found.join("\n")).toContain("::-webkit-datetime-edit");
  });

  it("refuses a colour it cannot resolve, and a missing block", () => {
    expect(textContrastProblems(edited("--muted: #56636b;", "--muted: hsl(0 0% 40%);"))).toEqual([
      "[text-contrast] light: unhandled text colour `hsl(0 0% 40%)`",
    ]);
    expect(
      textContrastProblems(REAL.replace(DARK, "@media (prefers-color-scheme: dark) {\n  html {")),
    ).toEqual([expect.stringContaining("[text-contrast] no")]);
  });
});

describe("nightPaletteProblems", () => {
  it("refuses a ground off the brand's pin, a mixed wash, and a wash of another hue", () => {
    expect(
      nightPaletteProblems(edited("--background: #0f171c;", "--background: #101820;", DARK)),
    ).toContain("[night-palette] --background is not BRAND_DARK_GROUND (#0f171c)");
    expect(
      nightPaletteProblems(
        edited(
          "--warning-tint: #33280f;",
          "--warning-tint: color-mix(in srgb, var(--warning) 10%, var(--surface));",
          DARK,
        ),
      ),
    ).toContain(
      "[night-palette] --warning-tint is `color-mix(in srgb, var(--warning) 10%, var(--surface))`, not a drawn hex",
    );
    expect(
      nightPaletteProblems(edited("--warning-tint: #33280f;", "--warning-tint: #0f2833;", DARK)),
    ).toContain("[night-palette] --warning-tint does not keep --warning's hue");
  });

  it("refuses a control edge that disappears against the shell", () => {
    expect(
      nightPaletteProblems(
        edited("--border-strong: #6c7f8a;", "--border-strong: #26333b;", DARK),
      ).join("\n"),
    ).toContain("--border-strong on --surface (WCAG 1.4.11)");
  });
});

describe("boatPaletteProblems", () => {
  it("refuses an ink under the deck's 6:1, by day and at night", () => {
    expect(
      boatPaletteProblems(edited("--muted: #34434d;", "--muted: #6a7780;", BOAT_DAY)).join("\n"),
    ).toContain("by day: --muted on --background");
    expect(
      boatPaletteProblems(edited("--muted: #a9bcc8;", "--muted: #5a6d78;", BOAT_NIGHT)).join("\n"),
    ).toContain("at night: --muted on --background");
  });

  it("refuses a selected wash that leans yellow", () => {
    expect(
      boatPaletteProblems(edited("--primary-tint: #d6e2ec;", "--primary-tint: #ece2d6;", BOAT_DAY)),
    ).toContain(
      "[boat-palette] by day: --primary-tint does not lean blue; a selected row is not a warning",
    );
  });

  it("refuses two palettes that stop sharing one navy", () => {
    expect(
      boatPaletteProblems(edited("--background: #0a141c;", "--background: #0b151d;", BOAT_NIGHT)),
    ).toContain("[boat-palette] the day --primary is not the night --background: one navy");
  });

  it("refuses a derived token frozen on Boat mode, or not redeclared there", () => {
    expect(
      boatPaletteProblems(
        edited("--success-strong: var(--success);", "--success-strong: #1c6b3a;", BOAT_DAY),
      ),
    ).toContain(
      "[boat-palette] --success-strong on .boat-mode is frozen as `#1c6b3a`; build it from Boat's own colours",
    );
    expect(
      boatPaletteProblems(edited("  --focus-ring: var(--primary);\n", "", BOAT_DAY)),
    ).toContain(
      "[boat-palette] --focus-ring is derived on :root and not redeclared on .boat-mode, so the roll call reads it in the office palette",
    );
  });
});
