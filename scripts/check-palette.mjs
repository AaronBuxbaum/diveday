import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import {
  AA_TEXT_CONTRAST,
  BRAND_DARK_GROUND,
  BRAND_DARK_SURFACE,
  contrastRatio,
  mixHex,
} from "../src/lib/shop-setup/brand.ts";

/**
 * Every ink the palettes in `src/app/globals.css` set on a fill clears its contrast there: the
 * day and night shells and their washes at AA, each night wash a drawn hue of its own signal, and
 * both Boat palettes at the deck's 6:1, with every token `:root` derives redeclared on Boat mode.
 *
 * ADR 20260901-diveday-reimagined draws the night palette; ADR 20261001-logbook, decision 6, as
 * amended by H-20261006-boat-mode-dark-sun, draws Boat mode light by day and navy at night.
 *
 * @guard palette
 * @rule surfaces
 */

const GUARD = "palette";
export const STYLESHEET = "src/app/globals.css";
const HEX = /^#[0-9a-f]{6}$/i;
const DECK_CONTRAST = 6;
const SURFACES = ["surface", "background", "surface-sunken"];

class MissingBlock extends Error {}

function tokensIn(block) {
  const tokens = {};
  for (const [, name, value] of block.matchAll(/--([a-z-]+):\s*([^;]+);/g)) {
    if (name && value) tokens[name] = value.trim();
  }
  return tokens;
}

function blockAfter(css, marker, end = "}") {
  const start = css.indexOf(marker);
  if (start < 0) throw new MissingBlock(`no ${JSON.stringify(marker)} block`);
  return css.slice(start, css.indexOf(end, start));
}

/** Runs `check`, turning a missing block or token into one problem instead of a crash. */
function collect(section, check) {
  const found = [];
  const fail = (text) => found.push(`[${section}] ${text}`);
  try {
    check(fail);
  } catch (error) {
    if (!(error instanceof MissingBlock)) throw error;
    fail(error.message);
  }
  return found;
}

function atLeast(fail, ink, fill, ratio, label) {
  const measured = contrastRatio(ink, fill);
  if (!(measured >= ratio)) fail(`${label}: ${measured.toFixed(2)}:1, under ${ratio}:1`);
}

/** The day and night text inks, placeholders and empty date masks on their real fills. */
export function textContrastProblems(rawCss) {
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");
  return collect("text-contrast", (fail) => {
    const day = tokensIn(blockAfter(css, ":root {"));
    const night = {
      ...day,
      ...tokensIn(blockAfter(css, "@media (prefers-color-scheme: dark) {\n  :root {")),
    };
    for (const [scheme, tokens] of [
      ["light", day],
      ["dark", night],
    ]) {
      const resolve = (value, ground = "#ffffff") => {
        const variable = value.match(/^var\(--([a-z-]+)\)$/)?.[1];
        if (variable) return resolve(tokens[variable] ?? "", ground);
        if (HEX.test(value)) return value;
        const strong = value.match(/^color-mix\(in srgb, black (\d+)%, var\(--([a-z-]+)\)\)$/);
        if (strong)
          return mixHex(resolve(`var(--${strong[2]})`, ground), "#000000", Number(strong[1]) / 100);
        const translucent = value.match(
          /^color-mix\(in srgb, var\(--([a-z-]+)\) (\d+)%, transparent\)$/,
        );
        if (translucent) {
          return mixHex(
            ground,
            resolve(`var(--${translucent[1]})`, ground),
            Number(translucent[2]) / 100,
          );
        }
        throw new MissingBlock(`${scheme}: unhandled text colour \`${value}\``);
      };
      const token = (name) => resolve(`var(--${name})`);
      const check = (ink, fill, label) =>
        atLeast(fail, ink, fill, AA_TEXT_CONTRAST, `${scheme}: ${label}`);
      for (const ink of [
        "foreground",
        "muted",
        "primary",
        "primary-hover",
        "success",
        "success-strong",
        "warning",
        "warning-strong",
        "danger",
        "info",
        "accent-deep",
      ]) {
        for (const fill of SURFACES) check(token(ink), token(fill), `--${ink} on --${fill}`);
      }
      for (const [fill, ink] of [
        ["primary-tint", "primary"],
        ["success-tint", "success-strong"],
        ["warning-tint", "warning-strong"],
        ["danger-tint", "danger"],
        ["accent-tint", "accent-deep"],
      ]) {
        for (const text of [ink, "foreground", "muted"])
          check(token(text), token(fill), `--${text} on --${fill}`);
      }
      for (const fill of ["primary", "primary-hover"])
        check(token("primary-foreground"), token(fill), `--primary-foreground on --${fill}`);
      check(token("accent-foreground"), token("accent"), "--accent-foreground on --accent");
      for (const selector of [
        "input::placeholder,\n  textarea::placeholder {",
        "input[data-empty]:not(:focus)::-webkit-datetime-edit {",
      ]) {
        const value = blockAfter(css, selector).match(/color:\s*([^;]+);/)?.[1];
        if (value === undefined) {
          fail(`${scheme}: \`${selector.replace(/\s+/g, " ")}\` sets no colour`);
          continue;
        }
        for (const fill of SURFACES) {
          const background = token(fill);
          check(
            resolve(value, background),
            background,
            `\`${selector.split(",")[0].replace(" {", "")}\` on --${fill}`,
          );
        }
      }
    }
  });
}

function hue(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return Number.NaN;
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return (((h * 60) % 360) + 360) % 360;
}

function hueDistance(a, b) {
  const diff = Math.abs(hue(a) - hue(b)) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/** The dark `:root`: the brand's pinned ground, washes drawn as hues, and every ink AA where it sits. */
export function nightPaletteProblems(rawCss) {
  return collect("night-palette", (fail) => {
    const tokens = tokensIn(
      blockAfter(rawCss, "@media (prefers-color-scheme: dark) {\n  :root {", "\n  }\n}"),
    );
    const token = (name) => {
      const value = tokens[name];
      if (!value) throw new MissingBlock(`no dark --${name}`);
      return value;
    };
    if (token("background") !== BRAND_DARK_GROUND)
      fail(`--background is not BRAND_DARK_GROUND (${BRAND_DARK_GROUND})`);
    if (token("surface") !== BRAND_DARK_SURFACE)
      fail(`--surface is not BRAND_DARK_SURFACE (${BRAND_DARK_SURFACE})`);
    for (const [wash, signal] of [
      ["primary-tint", "primary"],
      ["success-tint", "success"],
      ["warning-tint", "warning"],
      ["danger-tint", "danger"],
      ["accent-tint", "accent"],
    ]) {
      if (!HEX.test(token(wash))) fail(`--${wash} is \`${token(wash)}\`, not a drawn hex`);
      else if (!(hueDistance(token(wash), token(signal)) < 30))
        fail(`--${wash} does not keep --${signal}'s hue`);
    }
    const surfaces = ["background", "surface", "surface-sunken"];
    for (const ink of [
      "foreground",
      "muted",
      "primary",
      "primary-hover",
      "accent",
      "accent-deep",
      "success",
      "warning",
      "danger",
      "info",
    ]) {
      for (const surface of surfaces)
        atLeast(fail, token(ink), token(surface), AA_TEXT_CONTRAST, `--${ink} on --${surface}`);
    }
    atLeast(
      fail,
      token("primary-foreground"),
      token("primary"),
      AA_TEXT_CONTRAST,
      "--primary-foreground on --primary",
    );
    for (const [wash, ink] of [
      ["primary-tint", "primary"],
      ["success-tint", "success"],
      ["warning-tint", "warning"],
      ["danger-tint", "danger"],
      ["accent-tint", "accent-deep"],
    ]) {
      for (const over of [ink, "foreground", "muted"])
        atLeast(fail, token(over), token(wash), AA_TEXT_CONTRAST, `--${over} on --${wash}`);
    }
    atLeast(
      fail,
      token("border-strong"),
      token("surface"),
      3,
      "--border-strong on --surface (WCAG 1.4.11)",
    );
  });
}

/** `alpha` of `ink` over `ground`, as a translucent fill lands. */
function over(ink, ground, alpha) {
  const channel = (hex, i) => Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2]
    .map((i) =>
      Math.round(channel(ink, i) * alpha + channel(ground, i) * (1 - alpha))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

const channels = (hex) =>
  [0, 1, 2].map((i) => Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16));

/** Both `.boat-mode` palettes at the deck's 6:1, one navy-and-yellow identity, and every derived token redeclared. */
export function boatPaletteProblems(css) {
  return collect("boat-palette", (fail) => {
    const day = tokensIn(blockAfter(css, ":root.boat-mode,\n.boat-mode {"));
    const night = tokensIn(
      blockAfter(css, "@media (prefers-color-scheme: dark) {\n  :root.boat-mode,\n  .boat-mode {"),
    );
    for (const [when, tokens] of [
      ["by day", day],
      ["at night", night],
    ]) {
      const token = (name) => {
        const value = tokens[name];
        if (!value || !HEX.test(value)) throw new MissingBlock(`${when}: no hex --${name}`);
        return value;
      };
      const deck = (ink, fill) =>
        atLeast(fail, token(ink), token(fill), DECK_CONTRAST, `${when}: --${ink} on --${fill}`);
      for (const ink of [
        "foreground",
        "muted",
        "primary",
        "success",
        "warning",
        "danger",
        "info",
      ]) {
        for (const ground of ["background", "surface", "surface-sunken"]) deck(ink, ground);
      }
      deck("primary-foreground", "primary");
      deck("accent-foreground", "accent");
      for (const [wash, signal] of [
        ["primary-tint", "primary"],
        ["accent-tint", "foreground"],
        ["success-tint", "success"],
        ["warning-tint", "warning"],
        ["danger-tint", "danger"],
      ]) {
        deck(signal, wash);
      }
      const [red = 0, , blue = 0] = channels(token("primary-tint"));
      if (!(blue > red))
        fail(`${when}: --primary-tint does not lean blue; a selected row is not a warning`);
      const [accentRed = 0, , accentBlue = 0] = channels(token("accent-tint"));
      if (!(accentBlue > accentRed)) fail(`${when}: --accent-tint does not lean blue`);
      const [warnRed = 0, , warnBlue = 0] = channels(token("warning-tint"));
      if (!(warnRed > warnBlue)) fail(`${when}: --warning-tint does not lean red`);
      for (const signal of ["success", "warning", "danger"]) {
        const fill = over(token(signal), token("surface-sunken"), 0.15);
        const measured = contrastRatio(token(signal), fill);
        if (!(measured > 4.5))
          fail(
            `${when}: --${signal} on its 15% fill is ${measured.toFixed(2)}:1, the roll-call rows' tint needs over 4.5:1`,
          );
      }
    }
    if (!(contrastRatio(day.background ?? "", "#ffffff") < 1.1))
      fail("by day: the ground is not light");
    if (!(contrastRatio(night.background ?? "", "#000000") < 1.5))
      fail("at night: the ground is not dark");
    if (day.primary !== night.background)
      fail("the day --primary is not the night --background: one navy");
    if (day["primary-foreground"] !== night.primary)
      fail("the day --primary-foreground is not the night --primary: one safety yellow");
    const derived = Object.entries(tokensIn(blockAfter(css, ":root {\n")))
      .filter(([, value]) => value.includes("var(--"))
      .map(([name]) => name);
    for (const expected of ["focus-ring", "primary-sunken", "success-strong", "warning-strong"]) {
      if (!derived.includes(expected))
        fail(`--${expected} is no longer derived on :root; the scan of derived tokens is broken`);
    }
    for (const name of derived) {
      const value = day[name];
      if (value === undefined)
        fail(
          `--${name} is derived on :root and not redeclared on .boat-mode, so the roll call reads it in the office palette`,
        );
      else if (!/var\(--/.test(value))
        fail(`--${name} on .boat-mode is frozen as \`${value}\`; build it from Boat's own colours`);
    }
  });
}

export function paletteProblems(css) {
  return [...textContrastProblems(css), ...nightPaletteProblems(css), ...boatPaletteProblems(css)];
}

function main() {
  const problems = paletteProblems(readFileSync(path.join(process.cwd(), STYLESHEET), "utf8"));
  if (problems.length > 0) {
    console.error(`${GUARD}:\n${problems.map((p) => `- ${STYLESHEET}: ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`${GUARD}: every ink in ${STYLESHEET} clears its contrast on the fills it sits on`);
}

if (import.meta.main) main();
