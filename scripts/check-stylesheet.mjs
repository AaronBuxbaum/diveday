import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { JSDOM } from "jsdom";
import { MOTION_RUNGS } from "../src/lib/platform/motion.ts";
import {
  baseLayerRules,
  declarations,
  topLevelBlocks,
  unlayeredRules,
  withoutCssComments,
} from "./stylesheet.mjs";
import { readBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

/**
 * `src/app/globals.css` keeps the app-wide contracts every component leans on: one focus ring and
 * the element defaults in `@layer base` where a utility can still beat them, no unlayered element
 * rule without its stated reason, no tap highlight on any control, the motion curves and rungs in
 * `@theme`, a disclosure body that moves only opacity and a translate, paper with one face, the
 * scroll-driven fades on a chip row and a table, a segment corner of 3px, and one moving drawing.
 *
 * Each contract in `CONTRACTS` reads the stylesheet as rules (`scripts/stylesheet.mjs`) or as text,
 * and asks jsdom what a selector matches where a selector read as a string cannot say. The paper
 * contract also refuses a `print:` variant in any tracked file under `src`.
 *
 * @guard stylesheet
 * @rule surfaces
 */

const GUARD = "stylesheet";
export const STYLESHEET = "src/app/globals.css";

const lineAt = (text, index) => (index < 0 ? undefined : text.slice(0, index).split("\n").length);
const problem = (contract, text, line) => ({ contract, text, line });

export const RING = { outline: "3px solid var(--focus-ring)", "outline-offset": "2px" };
const KEYBOARD_CONTROLS = ["a", "button", "input", "select", "textarea", "summary"];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Whether `selector` matches the element `query` finds in `html`; an unparsable selector matches nothing. */
function matchesIn(document, html, query, selector) {
  document.body.innerHTML = html;
  const element = document.querySelector(query);
  try {
    return element?.matches(selector) ?? false;
  } catch {
    return false;
  }
}

function focusRing(css) {
  const found = [];
  const add = (text, line) => found.push(problem("focus-ring", text, line));
  const base = baseLayerRules(css);
  const global = base.find((rule) => rule.prelude.includes(":focus-visible"));
  if (!global) add("no :focus-visible rule inside @layer base; the global ring belongs there");
  for (const stray of unlayeredRules(css).filter(
    (rule) => rule.prelude.includes(":focus") && /\boutline\b/.test(rule.body),
  )) {
    add(
      `\`${stray.prelude}\` draws a focus outline outside any layer, which beats every layered utility`,
      stray.line,
    );
  }
  if (global) {
    for (const control of KEYBOARD_CONTROLS) {
      if (!new RegExp(`[(,\\s]${control}[,)\\s]`).test(global.prelude)) {
        add(`the global ring does not reach \`${control}\``, global.line);
      }
    }
    if (!same(declarations(global.body), RING)) {
      add("the global ring is not exactly 3px of --focus-ring at a 2px offset", global.line);
    }
  }
  const inner = base.find((rule) => rule.prelude.includes(":focus-within:not(:focus)"));
  if (!inner || !/\binput\b/.test(inner.prelude) || !same(declarations(inner.body), RING)) {
    add(
      "no @layer base `input` rule draws the global ring on :focus-within:not(:focus), so a date box's calendar button shows no focus",
      inner?.line,
    );
  }
  const utility = (name) =>
    topLevelBlocks(css).find((block) => block.prelude === `@utility ${name}`);
  const ring = utility("focus-ring");
  if (!same(declarations(ring?.body ?? ""), RING)) {
    add("`@utility focus-ring` is not the global ring", ring?.line);
  }
  const inset = utility("focus-ring-inset");
  if (!same(declarations(inset?.body ?? ""), { ...RING, "outline-offset": "-3px" })) {
    add("`@utility focus-ring-inset` is not the global ring at a -3px offset", inset?.line);
  }
  return found;
}

function pointerCursor(css, { document }) {
  const rule = baseLayerRules(css).find(
    (candidate) => declarations(candidate.body).cursor === "pointer",
  );
  if (!rule) return [problem("pointer-cursor", "no `cursor: pointer` rule inside @layer base")];
  const found = [];
  const reaches = [
    ['<button type="button">Seat</button>', "button"],
    ["<details><summary>More</summary></details>", "summary"],
    ['<div role="button" tabindex="0">Pick</div>', "[role=button]"],
  ];
  for (const [html, query] of reaches) {
    if (!matchesIn(document, html, query, rule.prelude)) {
      found.push(problem("pointer-cursor", `the pointer cursor does not reach ${html}`, rule.line));
    }
  }
  if (matchesIn(document, '<button type="button" disabled>Seat</button>', "button", rule.prelude)) {
    found.push(
      problem("pointer-cursor", "the pointer cursor reaches a disabled button", rule.line),
    );
  }
  return found;
}

function textWrap(css, { document }) {
  const rule = baseLayerRules(css).find(
    (candidate) => declarations(candidate.body)["text-wrap-style"] === "pretty",
  );
  if (!rule) return [problem("text-wrap", "no `text-wrap-style: pretty` rule inside @layer base")];
  const found = [];
  if ("text-wrap" in declarations(rule.body)) {
    found.push(
      problem(
        "text-wrap",
        "the pretty wrap sets the `text-wrap` shorthand, which undoes an inherited nowrap; set only `text-wrap-style`",
        rule.line,
      ),
    );
  }
  document.body.innerHTML = `<main>
      <p>para</p><ul><li>item</li></ul><dl><dt>t</dt><dd>def</dd></dl>
      <figure><figcaption>cap</figcaption></figure>
    </main>`;
  for (const target of document.querySelectorAll("p, li, dd, figcaption")) {
    let matched = false;
    try {
      matched = target.matches(rule.prelude);
    } catch {}
    if (!matched) {
      found.push(
        problem(
          "text-wrap",
          `the pretty wrap does not reach <${target.tagName.toLowerCase()}>`,
          rule.line,
        ),
      );
    }
  }
  return found;
}

function tapHighlight(rawCss) {
  const blocks = [...rawCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) =>
    /-webkit-tap-highlight-color:\s*transparent/.test(body ?? ""),
  );
  if (blocks.length === 0) {
    return [problem("tap-highlight", "no rule turns the UA tap highlight off")];
  }
  const covered = blocks
    .map(([, selector]) => (selector ?? "").replace(/\/\*[\s\S]*?\*\//g, ""))
    .join(",")
    .split(",")
    .map((one) => one.trim())
    .filter(Boolean);
  return KEYBOARD_CONTROLS.filter((control) => !covered.includes(control)).map((control) =>
    problem(
      "tap-highlight",
      `the tap highlight reset does not cover \`${control}\`; every control a finger can land on needs it`,
      lineAt(rawCss, blocks[0].index ?? -1),
    ),
  );
}

/**
 * The unlayered element rules that must beat a utility, each with the reason it must. An entry
 * without a sentence of reason would make this list the new unlayered block.
 */
export const UNLAYERED_ALLOWED = {
  "select:not([multiple]):not([size])":
    "The closed select's arrow strip: its padding-inline-end must beat controlClass's px-3, or option text runs under the arrow on every select.",
  "select:not([multiple]):not([size]):dir(rtl)":
    "The same arrow, mirrored for a script written the other way; it moves with the rule above.",
  body: "The document's ground, ink, face and overflow-x: clip, which must hold whatever a layout puts on <body>; the page never scrolls sideways.",
  "html:has([data-staff-sidebar])":
    "Publishes --shell-start, the sidebar's width, to the page: a custom property no utility writes, not an element default.",
  "html:has([data-staff-tabbar])":
    "Publishes --tabbar-h on a phone: a custom property no utility writes, as the sidebar's.",
  "html:has([data-chrome-bar])":
    "Shell geometry the chrome bar publishes (its height as scroll padding), which every sticky offset reads.",
  "html:has([data-chrome-stacked])":
    "The chrome bar's taller base height on a phone when the shop name stacks above the tabs: publishes --chrome-base-h for fixed and measured headers.",
  "html:has([data-chrome-natural])":
    "Publishes the public header's measured --chrome-h or its base fallback for sticky offsets; no utility writes this shell geometry property.",
  "html:has([data-sticky-actions])":
    "Scroll padding for a page with a sticky action bar, so a jumped-to field lands above it.",
  "html:has([data-foot-bar])": "Scroll padding for a page with a foot bar, as above.",
  "body:has([data-foot-bar])":
    "Room under the last line for the foot bar, which nothing on <body> sets.",
  "*, *::before, *::after":
    "The reduced-motion kill-switch, !important by design so it beats every utility.",
  "details::details-content":
    "The disclosure's open and close motion; no utility reaches the ::details-content pseudo-element, and the reduced-motion copy must beat it.",
  "details[open]::details-content": "The open half of the same motion.",
  "details::details-content, details[open]::details-content":
    "Reduced motion: the disclosure opens without travelling, and that must beat the motion above.",
};

const BASE_ELEMENT_DEFAULTS = [
  "input, select, textarea",
  "input::placeholder, textarea::placeholder",
  "summary",
  "html[data-device-text-size]",
  "button, a, summary, input, select, textarea",
];

function selectorList(prelude) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of prelude) {
    if (char === "(" || char === "[") depth++;
    if (char === ")" || char === "]") depth--;
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

function subjectOf(selector) {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selector.length; index++) {
    const char = selector[index];
    if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") depth--;
    else if (depth === 0 && /[\s>+~]/.test(char ?? "")) start = index + 1;
  }
  return selector.slice(start);
}

const namesClassOrId = (selector) =>
  /[.#]/.test(selector.replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"/g, ""));

/**
 * A type selector (or `*`) as the subject, with no class, id or data-marked ancestor scoping it to a
 * surface; a mixed list counts when any one selector is global.
 */
export function isElementRule(prelude) {
  return selectorList(prelude).some((selector) => {
    const target = subjectOf(selector);
    const ancestors = selector.slice(0, selector.length - target.length);
    const surfaceAncestor = /\[data-[\w-]+(?:[\s=\]])/.test(ancestors);
    return /^(\*|[a-z][a-z0-9-]*)/.test(target) && !namesClassOrId(selector) && !surfaceAncestor;
  });
}

const normalise = (prelude) => prelude.replace(/\s+/g, " ").trim();

function unlayered(css, { allowed = UNLAYERED_ALLOWED } = {}) {
  const found = [];
  const add = (text, line) => found.push(problem("unlayered-rules", text, line));
  const rules = unlayeredRules(css)
    .map((rule) => ({ ...rule, prelude: normalise(rule.prelude) }))
    .filter((rule) => isElementRule(rule.prelude));
  for (const rule of rules.filter((r) => !(r.prelude in allowed))) {
    add(
      `\`${rule.prelude}\` is an element rule outside any layer, which beats every utility; put it in @layer base, or add it to UNLAYERED_ALLOWED in scripts/check-stylesheet.mjs with the reason it must win`,
      rule.line,
    );
  }
  for (const [prelude, reason] of Object.entries(allowed)) {
    if (reason.length <= 30)
      add(`UNLAYERED_ALLOWED's \`${prelude}\` needs a reason, in a sentence`);
  }
  const present = new Set(rules.map((rule) => rule.prelude));
  for (const prelude of Object.keys(allowed).filter((p) => !present.has(p))) {
    add(
      `UNLAYERED_ALLOWED lists \`${prelude}\`, which is no longer an unlayered rule; delete the entry`,
    );
  }
  const base = new Set(baseLayerRules(css).map((rule) => normalise(rule.prelude)));
  for (const prelude of BASE_ELEMENT_DEFAULTS.filter((p) => !base.has(p))) {
    add(
      `\`${prelude}\` is missing from @layer base, where an element default a utility may change belongs`,
    );
  }
  return found;
}

/** Drawn moments: each states a duration, and sits under the 600ms ceiling. */
const MOTION_MOMENTS = ["boat-leaves", "marketing-device-arrive", "marketing-roll-call-settle"];
/** The homepage walkthrough's paced changes and the group chat's loops: a period, not a speed. */
const MOTION_PACED = [
  "walk-star",
  "walk-grow",
  "walk-shrink",
  "marketing-chat-dot",
  "marketing-chat-nudge",
];
const DEAD_MOTION_UTILITIES = [/^\.card-scale-hint/m, /^\.progress-wave-fill/m];

function motionTokens(rawCss, { rungs }) {
  const found = [];
  const add = (text, line) => found.push(problem("motion-tokens", text, line));
  const start = rawCss.indexOf("@theme {");
  if (start < 0) return [problem("motion-tokens", "no plain `@theme` block")];
  const theme = rawCss.slice(start, rawCss.indexOf("\n}", start));
  const themeLine = lineAt(rawCss, start);
  for (const token of ["--ease-out-soft", "--ease-in-soft", "--ease-spring"]) {
    if (!theme.includes(`${token}:`))
      add(`\`${token}\` is not declared in @theme, so Tailwind emits no utility for it`, themeLine);
  }
  for (const declaration of [
    "--default-transition-timing-function: var(--ease-out-soft)",
    "--default-transition-duration: var(--motion-base)",
  ]) {
    if (!theme.includes(declaration)) add(`@theme does not say \`${declaration}\``, themeLine);
  }
  for (const [rung, ms] of Object.entries(rungs)) {
    if (!theme.includes(`--motion-${rung}: ${ms}ms;`)) {
      add(
        `@theme does not say \`--motion-${rung}: ${ms}ms;\`, which MOTION_RUNGS in src/lib/platform/motion.ts states`,
        themeLine,
      );
    }
  }
  for (const literal of rawCss.matchAll(/animation:\s*([\w-]+)\s+(\d+)ms/g)) {
    const [, name = "", ms = ""] = literal;
    if (MOTION_PACED.includes(name)) continue;
    const line = lineAt(rawCss, literal.index ?? -1);
    if (!MOTION_MOMENTS.includes(name))
      add(`\`${name} ${ms}ms\` is a duration in milliseconds where a rung belongs`, line);
    if (Number(ms) > 600) add(`\`${name} ${ms}ms\` runs past the 600ms ceiling`, line);
  }
  const root = rawCss.slice(rawCss.indexOf(":root {"), start);
  if (root.includes("--ease-out-soft:"))
    add(
      "`--ease-out-soft` is declared in :root, where it generates nothing",
      lineAt(rawCss, rawCss.indexOf("--ease-out-soft:")),
    );
  for (const dead of DEAD_MOTION_UTILITIES) {
    const match = rawCss.match(dead);
    if (match)
      add(
        `\`${match[0]}\` is a motion utility no component reaches for`,
        lineAt(rawCss, match.index ?? -1),
      );
  }
  return found;
}

/** Top-level `@media print` blocks, which close in column one; nested rules are indented. */
export const PRINT_BLOCK = /^@media print \{[\s\S]*?^\}/gm;

function disclosureMotion(rawCss) {
  const found = [];
  const add = (text, line) => found.push(problem("disclosure-motion", text, line));
  const rule = (selector) => {
    const start = rawCss.indexOf(`\n${selector} {`);
    if (start < 0) {
      add(`\`${selector}\` is not a top-level rule`);
      return { text: "", line: undefined };
    }
    return {
      text: rawCss.slice(start, rawCss.indexOf("}", start)),
      line: lineAt(rawCss, start + 1),
    };
  };
  const shut = rule("details::details-content");
  const open = rule("details[open]::details-content");
  if (shut.line !== undefined) {
    for (const needed of [
      "opacity: 0",
      "translate: 0 -0.25rem",
      "content-visibility var(--motion-base) allow-discrete",
      "var(--ease-in-soft)",
    ]) {
      if (!shut.text.includes(needed))
        add(`the shut disclosure body does not say \`${needed}\``, shut.line);
    }
    for (const layout of ["block-size", "height", "interpolate-size", "overflow"]) {
      if (shut.text.includes(layout))
        add(
          `the disclosure body moves \`${layout}\`, which is layout, not transform or opacity`,
          shut.line,
        );
    }
  }
  if (open.line !== undefined) {
    if (!open.text.includes("translate: none") || /translate: 0 0/.test(open.text)) {
      add(
        "the open disclosure body does not land on `translate: none`, so it stays a stacking context",
        open.line,
      );
    }
    if (!open.text.includes("transition-timing-function: var(--ease-out-soft)")) {
      add("the open disclosure body does not arrive on `var(--ease-out-soft)`", open.line);
    }
  }
  const screen = rawCss.replace(PRINT_BLOCK, "");
  const reopen = screen.match(/content-visibility\s*:\s*visible\s*!important/);
  if (reopen)
    add(
      "a screen rule forces a closed disclosure open with `content-visibility: visible !important`",
    );
  if (rawCss.includes(".diver-file-group"))
    add("`.diver-file-group` is back", lineAt(rawCss, rawCss.indexOf(".diver-file-group")));
  const printCss = [...rawCss.matchAll(PRINT_BLOCK)].map(([block]) => block).join("\n");
  const content = printCss.match(
    /\.marketing-capability-lines::details-content\s*\{([^}]+)\}/,
  )?.[1];
  if (
    content === undefined ||
    !/content-visibility\s*:\s*visible\s*!important/.test(content) ||
    !["display: block", "height: auto", "opacity: 1"].every((needed) => content.includes(needed))
  ) {
    add(
      "print does not open the marketing capability lists (`content-visibility: visible !important`, `display: block`, `height: auto`, `opacity: 1`)",
    );
  }
  const reduced = rawCss.indexOf("@media (prefers-reduced-motion: reduce) {");
  const block = reduced < 0 ? "" : rawCss.slice(reduced, rawCss.indexOf("\n}", reduced));
  if (
    !block.includes("details::details-content,") ||
    !block.includes("details[open]::details-content")
  ) {
    add(
      "the first reduced-motion block does not name `details::details-content` and `details[open]::details-content`, which `*` does not reach",
      lineAt(rawCss, reduced),
    );
  }
  return found;
}

/** The bodies of every `@media print` block, nested braces included. */
function printBlocks(css) {
  const blocks = [];
  for (const match of css.matchAll(/@media print\s*\{/g)) {
    let depth = 1;
    let index = (match.index ?? 0) + match[0].length;
    const start = index;
    while (depth > 0 && index < css.length) {
      if (css[index] === "{") depth += 1;
      if (css[index] === "}") depth -= 1;
      index += 1;
    }
    blocks.push(css.slice(start, index - 1));
  }
  return blocks;
}

function paperFace(rawCss, { document }) {
  const found = [];
  const add = (text) => found.push(problem("paper-face", text));
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, prelude, body]) => ({
    selector: (prelude ?? "").trim().replace(/\s+/g, " "),
    body: body ?? "",
  }));
  const matches = (element, selector) => {
    try {
      return element?.matches(selector) ?? false;
    } catch {
      return false;
    }
  };

  if (/trip-print-bundle|print-bundle-page|data-paper-screen/.test(css))
    add(
      "a packet backstop (`trip-print-bundle`, `print-bundle-page`, `data-paper-screen`) is back",
    );
  const print = printBlocks(css).join("\n");
  /** @type {[RegExp, string][]} */
  const printDress = [
    [/--(?:primary|foreground|background|surface|danger)\s*:/, "repaints a colour token"],
    [/(?:^|[\s,}])html\s*\{/, "restyles `html`"],
    [/(?:^|[{}])\s*\*,\s*\*::before/, "restyles every element"],
    [/button\[type="submit"\]/, "restyles submit buttons"],
    [/data-trip-details-paper|data-sticky-actions|data-print-content/, "dresses a screen surface"],
  ];
  for (const [pattern, what] of printDress) {
    if (pattern.test(print))
      add(`a \`@media print\` block ${what}: there is no print face for a screen`);
  }

  if (/print-color-adjust:\s*exact/.test(css))
    add("`print-color-adjust: exact` asks a printer for exact colour");
  const face = rules.find(
    (rule) => rule.selector === ".paper-sheet" && /--sheet-ink/.test(rule.body),
  );
  if (!/print-color-adjust:\s*economy/.test(face?.body ?? ""))
    add("the `.paper-sheet` face does not say `print-color-adjust: economy`");
  const tokens = [...(face?.body ?? "").matchAll(/--sheet-[a-z]+:\s*(#[0-9a-f]{6})/g)];
  if (tokens.length === 0) add("the `.paper-sheet` face declares no `--sheet-*` hex token");
  for (const [, hex = ""] of tokens) {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    if (!(r === g && g === b)) add(`the sheet token ${hex} is a hue, not a grey`);
  }
  for (const [, name, value] of (face?.body ?? "").matchAll(
    /--((?:success|warning|danger|info|primary|accent)[a-z-]*):\s*([^;]+);/g,
  )) {
    if (!/^var\(--sheet-(ink|ground)\)$/.test(value))
      add(`the sheet's \`--${name}\` is \`${value}\`, not ink or ground`);
  }
  if (/--sheet-band/.test(css)) add("`--sheet-band` is back");

  const strip = rules.find((rule) => rule.selector.startsWith(".paper-sheet *,"));
  if (!strip) add("no `.paper-sheet *,` strip outside any media query");
  /** @type {[RegExp, string][]} */
  const switchedOff = [
    [/background:\s*transparent/, "background"],
    [/box-shadow:\s*none/, "box-shadow"],
    [/text-shadow:\s*none/, "text-shadow"],
  ];
  for (const [pattern, what] of switchedOff) {
    if (strip && !pattern.test(strip.body))
      add(`the sheet's strip does not switch \`${what}\` off`);
  }
  if (printBlocks(css).some((block) => block.includes(".paper-sheet *,\n")))
    add("the sheet's strip is a print rule; a sheet wears one face on screen and paper");
  document.body.innerHTML = `<div class="card">screen</div>
      <section class="paper-sheet"><p class="bg-danger-tint">row</p></section>`;
  const stripSelector = strip?.selector.split(",")[0] ?? "x";
  if (
    matches(document.querySelector(".card"), stripSelector) ||
    !matches(document.querySelector(".bg-danger-tint"), stripSelector)
  ) {
    add("the sheet's strip does not reach exactly what sits inside a sheet");
  }

  document.body.innerHTML = `<section class="paper-sheet"><li class="border-s-4 border-danger">row</li>
      <li class="border-s-2">row</li></section><li id="screen" class="border-s-4">screen</li>`;
  const bar = rules.find((rule) => /border-s-4/.test(rule.selector));
  if (!/border-inline-start-width:\s*0/.test(bar?.body ?? ""))
    add("a thick edge bar on a sheet is not drawn as nothing (`border-inline-start-width: 0`)");
  if (
    [...document.querySelectorAll(".paper-sheet li")].some(
      (element) => !matches(element, bar?.selector ?? "x"),
    ) ||
    matches(document.getElementById("screen"), bar?.selector ?? "x")
  ) {
    add("the edge-bar rule does not reach exactly the bars inside a sheet");
  }
  const critical = rules.find((rule) => rule.selector === ".paper-sheet [data-print-critical]");
  if (
    !/border:\s*2px solid/.test(critical?.body ?? "") ||
    /background/.test(critical?.body ?? "")
  ) {
    add("`.paper-sheet [data-print-critical]` is not a 2px solid outline with no background");
  }

  const only = rules.find(
    (rule) =>
      rule.selector.startsWith("body:has(.paper-sheet-frame") &&
      /display:\s*none\s*!important/.test(rule.body),
  );
  if (!only) add("no `body:has(.paper-sheet-frame …)` rule hides the screen on paper");
  const selector = only?.selector ?? "";
  document.body.innerHTML = `<header id="chrome"><button>Menu</button></header>
      <main id="screen-around"><form id="answers"><input name="birthdate" /></form>
      <div class="paper-sheet-frame" data-paper-print-only=""><div>
      <section class="paper-sheet"><p id="sheet-line">Name</p></section></div></div></main>
      <div id="toast">Saved</div>`;
  for (const id of ["chrome", "answers", "toast"]) {
    if (!matches(document.getElementById(id), selector))
      add(`a page holding a sheet still prints its #${id}`);
  }
  for (const kept of ["#screen-around", ".paper-sheet-frame", ".paper-sheet", "#sheet-line"]) {
    if (matches(document.querySelector(kept), selector))
      add(`a page holding a sheet hides ${kept} on paper`);
  }
  const around = rules.find(
    (rule) => rule.selector.includes(":has(.paper-sheet-frame") && /padding-inline/.test(rule.body),
  );
  if (!matches(document.getElementById("screen-around"), around?.selector ?? "x"))
    add("a sheet's ancestors keep their layout on paper");
  if (matches(document.body, around?.selector ?? "x")) add("the body loses its margin on paper");
  document.body.innerHTML = `<header id="chrome">Menu</header><main>Screen</main>`;
  if (matches(document.getElementById("chrome"), selector))
    add("a page with no sheet hides its screen on paper");

  const hiddenOnly = rules.find((rule) => rule.selector.startsWith("body:has(.paper-sheet-frame"));
  const hiddenAround = rules.find((rule) => /padding-inline/.test(rule.body));
  document.body.innerHTML = `<main id="prep">Prep</main>
      <div id="kept" style="display: none"><div class="paper-sheet-frame" data-paper-print-only=""><div>
      <section class="paper-sheet">Manifest</section></div></div></div>`;
  if (matches(document.getElementById("prep"), hiddenOnly?.selector ?? ""))
    add("a sheet kept alive on a hidden route blanks the page on screen when it prints");
  if (matches(document.getElementById("kept"), hiddenAround?.selector ?? "x"))
    add("a sheet kept alive on a hidden route still lays out its ancestors for paper");

  for (const rule of rules.filter((r) =>
    /\.paper-sheet(-band|-mark|-frame)?\s*$/.test(r.selector),
  )) {
    for (const [, value = ""] of rule.body.matchAll(
      /(?:^|[;\s])background(?:-color)?:\s*([^;]+);/g,
    )) {
      if (!/^(var\(--sheet-ground\)|var\(--surface-sunken\)|none)$/.test(value.trim())) {
        add(
          `\`${rule.selector}\` has the background \`${value.trim()}\`; a sheet's only fill is its ground`,
        );
      }
    }
  }
  return found;
}

/** A `print:` variant: a screen dressing for a printer that never sees it. */
export const PRINT_VARIANT = /(^|[\s"'`{])print:[a-z[&!-]/;

/** The `print:` problems across `files` (`[file, text]` pairs). */
export function printVariantProblems(files) {
  return files.flatMap(([file, text]) =>
    printVariants(file, text).map(
      (hit) =>
        `${hit.file}:${hit.line}: [paper-face] a \`print:\` variant dresses a screen for a printer; a printed document is a PaperSheet, which wears one face: ${hit.text.slice(0, 140)}`,
    ),
  );
}

/** Every line of `text` that wears a `print:` variant, as `{ file, line, text }`. */
export function printVariants(file, text) {
  if (text.includes("\0")) return [];
  return text
    .split("\n")
    .flatMap((line, index) =>
      PRINT_VARIANT.test(line) ? [{ file, line: index + 1, text: line.trim() }] : [],
    );
}

/** The body of the block opened by the first `prelude {` at or after `from`, braces balanced. */
function blockAfter(css, prelude, from = 0) {
  const at = css.indexOf(prelude, from);
  if (at < 0) return "";
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let index = open; index < css.length; index++) {
    if (css[index] === "{") depth++;
    if (css[index] === "}" && --depth === 0) return css.slice(open + 1, index);
  }
  return "";
}

const SCROLL_TIMELINE_SUPPORT = "@supports (animation-timeline: scroll())";

function chipFades(css) {
  const found = [];
  const add = (text) => found.push(problem("chip-fades", text));
  for (const name of ["--chip-fade-start", "--chip-fade-end"]) {
    const rule = blockAfter(css, `@property ${name}`);
    if (!/syntax:\s*"<length>"/.test(rule)) add(`\`@property ${name}\` is not a <length>`);
    if (!/initial-value:\s*0(px)?;/.test(rule)) add(`\`@property ${name}\` does not start at 0`);
  }
  const supports = [];
  for (let at = css.indexOf(SCROLL_TIMELINE_SUPPORT); at >= 0; ) {
    supports.push(blockAfter(css, SCROLL_TIMELINE_SUPPORT, at));
    at = css.indexOf(SCROLL_TIMELINE_SUPPORT, at + 1);
  }
  const block = supports.find((body) => body.includes(".chip-scroller"));
  if (block === undefined) add(`no \`${SCROLL_TIMELINE_SUPPORT}\` block holds .chip-scroller`);
  const rule = (block ?? "").slice((block ?? "").indexOf(".chip-scroller"));
  if (!/^\.chip-scroller\s*\{\s*@variant max-sm\s*\{/.test(rule))
    add(".chip-scroller's fade is not inside its own `@variant max-sm`");
  if (!/mask-image:[^;]*var\(--chip-fade-start\)[^;]*var\(--chip-fade-end\)/.test(rule))
    add(".chip-scroller's mask does not use --chip-fade-start then --chip-fade-end");
  if (!/animation-timeline:\s*scroll\(self inline\)/.test(rule))
    add(".chip-scroller's fades do not run on its own inline scroll");
  const end = blockAfter(css, "@keyframes chip-fade-end");
  if (
    !/--chip-fade-end:\s*[1-9]/.test(
      blockAfter(css, "from", css.indexOf("@keyframes chip-fade-end")),
    )
  )
    add("`@keyframes chip-fade-end` does not start at a length");
  if (!/to\s*\{\s*--chip-fade-end:\s*0(px)?;?\s*\}/.test(end))
    add("`@keyframes chip-fade-end` does not end at 0");
  if (
    !/from\s*\{\s*--chip-fade-start:\s*0(px)?;?\s*\}/.test(
      blockAfter(css, "@keyframes chip-fade-start"),
    )
  )
    add("`@keyframes chip-fade-start` does not start at 0");
  return found;
}

function segmentCorner(rawCss) {
  const found = [];
  const add = (text) => found.push(problem("segment-corner", text));
  const inset = rawCss.match(/--radius-inset:\s*([\d.]+)rem;/);
  if (!inset) add("globals.css does not declare --radius-inset in rem");
  if ((rawCss.match(/--spacing:/g) ?? []).length !== 1)
    add("--spacing is declared other than once");
  if (!/html\[data-device-text-size\] \{\s*--spacing: min\(0\.25rem,/.test(rawCss))
    add("enlarged device text no longer holds --spacing at min(0.25rem, …)");
  const px = Number(inset?.[1]) * 16 - 0.25 * 16 - 1;
  if (inset && px !== 3)
    add(
      `a segment's corner comes to ${px}px, not the 3px docs/design/pixel-craft.md and forms-and-controls.md quote`,
    );
  return found;
}

function tableScrollFade(css) {
  const found = [];
  const add = (text) => found.push(problem("table-scroll-fade", text));
  const rule = css.match(/(?<!\.paper-sheet )\.table-scroll-shell\s*\{([^}]*)\}/)?.[1] ?? "";
  if (!/animation-timeline:\s*scroll\(self inline\)/.test(rule))
    add(".table-scroll-shell's fade does not run on its own inline scroll");
  if (!/mask-image:/.test(rule)) add(".table-scroll-shell has no mask-image");
  const sheet = css.match(/\.paper-sheet \.table-scroll-shell\s*\{([^}]*)\}/)?.[1] ?? "";
  if (!/mask-image:\s*none/.test(sheet)) add("a table on a paper sheet keeps its mask");
  if (!/animation:\s*none/.test(sheet)) add("a table on a paper sheet keeps its animation");
  return found;
}

function boatMotion(rawCss) {
  const found = [];
  const add = (text, line) => found.push(problem("boat-motion", text, line));
  const rule = rawCss.match(/\.boat-leaves\s*\{([^}]*)\}/);
  if (!rule) add("globals.css does not declare .boat-leaves");
  const body = rule?.[1] ?? "";
  const line = lineAt(rawCss, rule?.index ?? -1);
  const duration = body.match(/animation:\s*boat-leaves\s+(\d+)ms/);
  if (rule && !duration) add(".boat-leaves does not state its own duration", line);
  if (Number(duration?.[1]) > 600) add(".boat-leaves runs past 600ms", line);
  if (rule && !body.includes("var(--ease-out-soft)"))
    add(".boat-leaves is not on --ease-out-soft", line);
  for (const drawing of rawCss.matchAll(
    /\.([a-z-]*(?:boat|turtle|reef|wreck)[a-z-]*)\s*\{[^}]*animation:/g,
  )) {
    if (drawing[1] !== "boat-leaves")
      add(`.${drawing[1]} is a second drawing that moves`, lineAt(rawCss, drawing.index ?? -1));
    else if (drawing.index !== rule?.index)
      add(".boat-leaves is animated by a second rule", lineAt(rawCss, drawing.index ?? -1));
  }
  return found;
}

export const CONTRACTS = [
  { id: "focus-ring", read: "comment-free", find: focusRing },
  { id: "pointer-cursor", read: "comment-free", find: pointerCursor },
  { id: "text-wrap", read: "comment-free", find: textWrap },
  { id: "unlayered-rules", read: "comment-free", find: unlayered },
  { id: "tap-highlight", read: "raw", find: tapHighlight },
  { id: "motion-tokens", read: "raw", find: motionTokens },
  { id: "disclosure-motion", read: "raw", find: disclosureMotion },
  { id: "paper-face", read: "raw", find: paperFace },
  { id: "chip-fades", read: "comment-free", find: chipFades },
  { id: "segment-corner", read: "raw", find: segmentCorner },
  { id: "table-scroll-fade", read: "comment-free", find: tableScrollFade },
  { id: "boat-motion", read: "raw", find: boatMotion },
];

/**
 * Every contract `rawCss` breaks, as `{ contract, text, line? }`.
 * @param {string} rawCss
 * @param {{ document?: Document, rungs?: typeof MOTION_RUNGS }} options
 */
export function stylesheetProblems(rawCss, { document, rungs = MOTION_RUNGS } = {}) {
  const ownDocument = document ?? new JSDOM("<!doctype html><body></body>").window.document;
  const commentFree = withoutCssComments(rawCss);
  return CONTRACTS.flatMap((contract) =>
    contract.find(contract.read === "raw" ? rawCss : commentFree, { document: ownDocument, rungs }),
  );
}

export function describeProblem({ contract, text, line }) {
  return `${STYLESHEET}${line === undefined ? "" : `:${line}`}: [${contract}] ${text}`;
}

function trackedFilesUnderSrc() {
  return readBounded("git", ["ls-files", "-z", "--", "src"], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.git,
  })
    .split("\0")
    .filter(Boolean);
}

function main() {
  const root = process.cwd();
  const read = (file) => readFileSync(path.join(root, file), "utf8");
  const problems = stylesheetProblems(read(STYLESHEET)).map(describeProblem);
  const files = [];
  for (const file of trackedFilesUnderSrc()) {
    try {
      files.push([file, read(file)]);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  problems.push(...printVariantProblems(files));
  if (problems.length > 0) {
    console.error(`${GUARD}:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `${GUARD}: ${STYLESHEET} keeps its ${CONTRACTS.map((c) => c.id).join(", ")} contracts`,
  );
}

if (import.meta.main) main();
