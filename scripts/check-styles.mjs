import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { filesUnder } from "./files-under.mjs";
import { blankComments, prepareLinePreservingSource } from "./line-preserving-source.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

/**
 * Styling goes through the design system: semantic colour tokens, the closed heading ramp,
 * opaque tints under coloured ink, direction-agnostic layout, and the leaving curve on every exit.
 *
 * One walk of `src` reads every file once and runs each rule in `RULES` over the files it holds.
 * Comments are blanked first, so prose about a class is never read as the class.
 *
 * - **tokens** (ADR 0004-design-tokens): no raw hex and no Tailwind palette-scale class under
 *   `src/app`, `src/components` and `src/features`, and no semantic colour utility whose
 *   `--color-*` token `src/app/globals.css` does not bind (it renders as nothing). Files rendered
 *   outside the stylesheet are exempt: Next's metadata-file names under `src/app`, and the exact
 *   paths in `exemptPaths`.
 * - **tinted-ink**: a coloured ink never sits on a translucent fill of its own hue in one class
 *   string (`bg-success/10 text-success`). The palette's contrast ratios were computed against
 *   `--surface`; a translucent fill contrasts against whatever is behind the element. The opaque
 *   `bg-<hue>-tint` is the fix. `BOAT_MODE_FILES` render under `.boat-mode`, a different palette.
 * - **type-ramp** (ADR 20260827-clearwater-surface-language): a heading takes a named level from
 *   `src/components/ui/typography.ts`; a bare `text-{lg…4xl}` beside `font-{semibold,bold}` under
 *   `src/app` or `src/components` is refused, as are an `<h2>` at `ITEM_TITLE_CLASS` and
 *   `LEAD_TITLE_CLASS` on a staff page.
 * - **logical-properties**: `ml-`/`mr-`/`pl-`/`pr-`/`left-`/`right-`/`text-left`/`text-right`/
 *   `border-l`/`border-r`/`rounded-l`/`rounded-r` under `src/app`, `src/components` and
 *   `src/features` are ratcheted per file in `scripts/ratchets.json`; a count may only fall.
 *   This is not a claim of RTL support.
 * - **exit-curves**: every exit animation in `src/app/globals.css` (a keyframe or selector with
 *   `out` or `dismiss` as a hyphen-separated word) runs on `--ease-in-soft`, and an exit written
 *   as the `animation-name:` longhand is refused.
 *
 * A line that genuinely means the refused form says `diveday:allow-<rule>: <why>` on the line or
 * the line above (tinted-ink, type-ramp, exit-curves). `--only <rule>` runs one rule; `--report
 * <rule> [prefix]` prints what that rule sees; `--write`/`--absorb "<why>"` bank the ratchet.
 */

const ROOT = process.cwd();
const isSourceFile = (relative) => [".ts", ".tsx"].includes(path.extname(relative));
const posix = (file) => file.split(path.sep).join("/");
const under = (roots) => (file) => roots.some((root) => posix(file).startsWith(`${root}/`));
const isTest = (file) => /\.test\.tsx?$/.test(file);
const listUnder = (root) => (directory) =>
  readdir(path.join(root, directory), { withFileTypes: true });

/** Every file under `roots` that `include` keeps, read once; a file gone by the read is `vanished`. */
export async function readTree(roots, listDirectory, readText, include = isSourceFile) {
  const sources = new Map();
  const vanished = [];
  for (const root of roots) {
    for (const file of await filesUnder(root, listDirectory, include)) {
      try {
        sources.set(file, await readText(file));
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
        vanished.push(file);
      }
    }
  }
  return { sources, vanished };
}

function findAll(sources, holds, find) {
  const details = new Map();
  for (const [file, source] of sources) {
    if (!holds(file)) continue;
    const hits = find(source, file);
    if (hits.length > 0) details.set(file, hits);
  }
  return details;
}

function exemptLine(lines, index, marker) {
  return marker.test(lines[index]) || (index > 0 && marker.test(lines[index - 1]));
}

const TOKEN_ROOTS = ["src/app", "src/components", "src/features"];
const metadataFileNames = new Set(["opengraph-image.tsx", "twitter-image.tsx", "manifest.ts"]);

/**
 * Rendered outside the stylesheet, so a CSS custom property cannot reach them: the satori chrome
 * the link-preview cards share, the brand mark's fills and the `theme-color` pair, the year
 * card's bitmap palette, and the raster fixtures. Exact paths, never a folder, so a neighbour
 * cannot opt out by moving house.
 */
const exemptPaths = new Set([
  "src/app/_og/card.tsx",
  "src/app/_brand/colors.ts",
  "src/features/reports/year-card.ts",
  "src/features/reports/year-card.test.ts",
  "src/features/public-site/og-rasterizer.test.ts",
]);

const holdsTokens = (file) =>
  under(TOKEN_ROOTS)(file) &&
  isSourceFile(file) &&
  !file.endsWith(".d.ts") &&
  !(metadataFileNames.has(path.basename(file)) && posix(file).startsWith("src/app/")) &&
  !exemptPaths.has(posix(file));

/** A hex colour of a valid length that does not continue into an identifier (`#add-diver`). */
export const hexColorPattern =
  /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])/g;

/** `(issue #722)` is a citation, not a dark red: digits only, after a citing word. */
const ISSUE_REFERENCE = /(?:\bissues?|\bPRs?|\bpull requests?)\s+#$/i;

function isIssueReference(source, index, match) {
  if (!/^#\d+$/.test(match)) return false;
  return ISSUE_REFERENCE.test(source.slice(0, index + 1));
}

const colorPrefixes = [
  "bg",
  "text",
  "border",
  "ring",
  "ring-offset",
  "fill",
  "stroke",
  "from",
  "via",
  "to",
  "divide",
  "outline",
  "decoration",
  "shadow",
  "accent",
  "caret",
  "placeholder",
];

const paletteNames = [
  "slate",
  "gray",
  "zinc",
  "neutral",
  "stone",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
];

export const paletteClassPattern = new RegExp(
  `(?:^|[^\\w-])((?:${colorPrefixes.join("|")})-(?:${paletteNames.join("|")})-(?:50|[1-9]00|950))(?![\\w-])`,
  "g",
);

/** Every raw colour in one file's source, as `{ line, text }`. */
export function findTokenViolations(source) {
  const { text: stripped, lineAt } = prepareLinePreservingSource(source);
  const found = [];
  for (const match of stripped.matchAll(hexColorPattern)) {
    if (isIssueReference(stripped, match.index, match[0])) continue;
    found.push({ line: lineAt(match.index) + 1, text: `raw hex ${match[0]}` });
  }
  for (const match of stripped.matchAll(paletteClassPattern)) {
    found.push({ line: lineAt(match.index) + 1, text: `palette-scale class ${match[1]}` });
  }
  return found.sort((a, b) => a.line - b.line);
}

const semanticFamilies = ["danger", "success", "warning", "info", "primary", "accent"];

export const semanticClassPattern = new RegExp(
  `(?:^|[^\\w-])(?:${colorPrefixes.join("|")})-((?:${semanticFamilies.join("|")})(?:-[a-z]+)*)(?![\\w-])`,
  "g",
);

/** The `--color-<name>` names a stylesheet binds. */
export function definedColorTokens(css) {
  return new Set([...css.matchAll(/--color-([a-z0-9-]+)\s*:/g)].map((match) => match[1]));
}

/** Every semantic colour utility in `source` whose token is not in `tokens`, as `{ line, text }`. */
export function findUndefinedColorClasses(source, tokens) {
  const { text: stripped, lineAt } = prepareLinePreservingSource(source);
  const found = [];
  for (const match of stripped.matchAll(semanticClassPattern)) {
    if (tokens.has(match[1])) continue;
    found.push({ line: lineAt(match.index + 1) + 1, text: `undefined color token ${match[1]}` });
  }
  return found;
}

/** The tokens rule's raw-colour hits under `root`: repo-relative file (posix) → hits. */
export async function scanTree(root = ROOT) {
  const { sources } = await readTree(TOKEN_ROOTS, listUnder(root), (file) =>
    readFile(path.join(root, file), "utf8"),
  );
  return new Map(
    [...findAll(sources, holdsTokens, findTokenViolations)].map(([file, hits]) => [
      posix(file),
      hits,
    ]),
  );
}

const HUES = ["primary", "success", "warning", "danger", "info", "accent"];
const ALLOW_TINTED_INK = /diveday:allow-tinted-ink/;

/** `bg-success/10` with `text-success` or `text-success-strong`, at any opacity. */
const TINTS = new Map(
  HUES.map((hue) => [
    hue,
    [new RegExp(`bg-${hue}\\/\\d+\\b`), new RegExp(`text-${hue}(-strong)?\\b`)],
  ]),
);

export function matchesTintedInk(hue, text) {
  const [fill, ink] = TINTS.get(hue) ?? [
    new RegExp(`bg-${hue}\\/\\d+\\b`),
    new RegExp(`text-${hue}(-strong)?\\b`),
  ];
  return fill.test(text) && ink.test(text);
}

/** The roll-call surfaces, whose page wraps every component beneath it in `.boat-mode`. */
const BOAT_MODE_FILES = new Set(
  [
    "src/app/shop/[shopSlug]/trips/[id]/manifest/_components/DiverRollCall.tsx",
    "src/app/shop/[shopSlug]/trips/[id]/manifest/_components/DiverRollCallRow.tsx",
    "src/app/shop/[shopSlug]/trips/[id]/manifest/_components/DiverRowPanel.tsx",
    "src/app/shop/[shopSlug]/trips/[id]/manifest/_components/DiverRowPrint.tsx",
    "src/app/shop/[shopSlug]/trips/[id]/manifest/_components/DiverFacts.tsx",
    "src/app/shop/[shopSlug]/trips/[id]/manifest/_components/SharedDepthAdvisories.tsx",
    "src/app/shop/[shopSlug]/trips/[id]/manifest/_components/CrewRollCall.tsx",
    "src/features/boarding/offline-manifest/OfflineManifestView.tsx",
  ].map((file) => path.normalize(file)),
);

export function findTintedInk(source) {
  const lines = source.split("\n");
  const found = [];
  lines.forEach((line, index) => {
    if (exemptLine(lines, index, ALLOW_TINTED_INK)) return;
    for (const hue of HUES) {
      if (matchesTintedInk(hue, line)) found.push({ line: index + 1, text: line.trim() });
    }
  });
  return found;
}

const RAMP_ROOTS = ["src/app", "src/components"];
const RAMP_MODULE = path.join("src", "components", "ui", "typography.ts");

/**
 * A ramp-sized `text-*` with a heading weight, in either order with a short run of classes
 * between; a `sm:`/`dark:` prefix is a breakpoint step beside a ramp constant, not a spelling.
 */
const RAMP_PATTERN =
  /(?<![-:\w])(?:text-(?:lg|xl|2xl|3xl|4xl)(?:[^"'`\n]{0,40}?(?<![-:\w])font-(?:semibold|bold))|font-(?:semibold|bold)(?:[^"'`\n]{0,40}?(?<![-:\w])text-(?:lg|xl|2xl|3xl|4xl)))\b/g;
const ALLOW_TYPE_RAMP = /diveday:allow-type-ramp:/;

export function findRampSpellings(source) {
  const lines = source.split("\n");
  const found = [];
  for (const [index, line] of lines.entries()) {
    if (exemptLine(lines, index, ALLOW_TYPE_RAMP)) continue;
    for (const match of line.matchAll(RAMP_PATTERN)) {
      found.push({ line: index + 1, text: match[0] });
    }
  }
  return found;
}

const ITEM_ON_H2 = /<h2\b[^>]*\bITEM_TITLE_CLASS\b/g;
const LEAD_USE = /\bLEAD_TITLE_CLASS\b/;

/** A section heading takes `SECTION_TITLE_CLASS`: no `<h2>` at the item rung, no staff lead. */
export function findSectionRungDrift(file, source) {
  const found = [];
  const lineOf = (offset) => source.slice(0, offset).split("\n").length;
  for (const match of source.matchAll(ITEM_ON_H2)) {
    found.push({
      line: lineOf(match.index),
      text: "an <h2> at ITEM_TITLE_CLASS — a section heading takes SECTION_TITLE_CLASS",
    });
  }
  if (posix(file).startsWith("src/app/shop/")) {
    for (const [index, line] of source.split("\n").entries()) {
      if (/^\s*(import\b|[A-Z_]+,\s*$|\}\s*from\b)/.test(line)) continue;
      if (/^\s*(\*|\/\/|\{\/\*)/.test(line)) continue;
      if (LEAD_USE.test(line)) {
        found.push({
          line: index + 1,
          text: "LEAD_TITLE_CLASS on a staff page — a section heading takes SECTION_TITLE_CLASS",
        });
      }
    }
  }
  return found;
}

const holdsRamp = (file) =>
  under(RAMP_ROOTS)(file) && !isTest(file) && !file.endsWith(".d.ts") && file !== RAMP_MODULE;

const LOGICAL_ROOTS = ["src/app", "src/components", "src/features"];

/** The physical utilities that have a logical twin; the vertical axis has none. */
const PHYSICAL = [
  ["ml-", "ms-"],
  ["mr-", "me-"],
  ["pl-", "ps-"],
  ["pr-", "pe-"],
  ["left-", "start-"],
  ["right-", "end-"],
  ["text-left", "text-start"],
  ["text-right", "text-end"],
  ["border-l", "border-s"],
  ["border-r", "border-e"],
  ["rounded-l", "rounded-s"],
  ["rounded-r", "rounded-e"],
];

/** A utility with its variants (`sm:ml-2`, `-ml-1`), anchored so `border-r` misses `border-red-500`. */
const patternFor = (utility) =>
  new RegExp(
    `(?<![\\w-])-?(?:[a-z-]+:)*${utility}${utility.endsWith("-") ? "[\\w./\\[\\]%-]+" : ""}(?![\\w-])`,
    "g",
  );

const PHYSICAL_PATTERNS = PHYSICAL.map(([physical, logical]) => [patternFor(physical), logical]);

/** Every physical directional utility in one file's source, as `{ line, text, logical }`. */
export function physicalUtilitiesInSource(source) {
  const hits = [];
  blankComments(source)
    .split("\n")
    .forEach((line, index) => {
      for (const [pattern, logical] of PHYSICAL_PATTERNS) {
        for (const match of line.matchAll(pattern)) {
          hits.push({ line: index + 1, text: match[0], logical });
        }
      }
    });
  return hits;
}

/** Every physical directional utility under `roots`, and the files gone between walk and read. */
export async function physicalUtilitiesInTree(roots, listDirectory, readText) {
  const { sources, vanished } = await readTree(roots, listDirectory, readText);
  return { details: findAll(sources, () => true, physicalUtilitiesInSource), vanished };
}

/** The baseline entries the scan found clean; a vanished file was never read, so it is not one. */
export function staleBaselineEntries(baselineCounts, { details, vanished }) {
  const gone = new Set(vanished);
  return Object.keys(baselineCounts).filter((file) => !gone.has(file) && !details.has(file));
}

const STYLESHEET = "src/app/globals.css";
const EXIT_CURVE = "var(--ease-in-soft)";
const ALLOW_EXIT_CURVE = /diveday:allow-exit-curve/;

/** `slide-out-right` and `toast-dismiss` are exits; `board-menu-in` and `fade-in` are not. */
export function isExitName(name) {
  return name
    .trim()
    .split("-")
    .some((word) => word === "out" || word === "dismiss");
}

/** Every exit animation the stylesheet declares, and whether it leaves on the right curve. */
export function findExitAnimations(css) {
  const found = [];
  const lines = css.split("\n");
  let selector = "";
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed.endsWith("{") && !trimmed.startsWith("@keyframes")) {
      selector = trimmed.slice(0, -1).trim();
    }
    const exempt = exemptLine(lines, index, ALLOW_EXIT_CURVE);
    const longhand = trimmed.match(/^animation-name:\s*([^;]+);/);
    if (longhand && isExitName(longhand[1])) {
      found.push({
        line: index + 1,
        name: longhand[1].trim(),
        declaration: trimmed,
        shape: "longhand",
        ok: exempt,
        exempt,
      });
      return;
    }
    const shorthand = trimmed.match(/^animation:\s*([^;]+);/);
    if (!shorthand) return;
    const value = shorthand[1];
    const name = value.trim().split(/\s+/)[0];
    if (name === "none") return;
    if (!isExitName(name) && !isExitName(selector)) return;
    found.push({
      line: index + 1,
      name,
      selector,
      declaration: trimmed,
      shape: "shorthand",
      ok: exempt || value.includes(EXIT_CURVE),
      exempt,
    });
  });
  return found;
}

/** The exits that do not leave on `--ease-in-soft`. */
export function findExitCurveViolations(css) {
  return findExitAnimations(css).filter((animation) => !animation.ok);
}

/**
 * The rules over one shared read of `src`: what each holds, what it finds per file, how it
 * fails and what it says when clean. `ratchet` rules compare against `scripts/ratchets.json`.
 */
export const RULES = [
  {
    id: "tokens",
    holds: holdsTokens,
    find: (source, _file, { tokens }) => [
      ...findUndefinedColorClasses(source, tokens),
      ...findTokenViolations(source),
    ],
    heading: "Non-token colour values and undefined colour utilities",
    fix: "Components style through semantic tokens only — no raw hex, no palette-scale classes. Add a token to src/app/globals.css (light and dark values) and use its utility; a utility with no --color-* token renders as nothing. See docs/architecture/decisions/0004-design-tokens.md.",
    clean: "tokens: components use semantic tokens only",
  },
  {
    id: "tinted-ink",
    holds: (file) => under(["src"])(file) && isSourceFile(file) && !BOAT_MODE_FILES.has(file),
    find: (source) => findTintedInk(source),
    heading: "Coloured ink on a translucent fill of its own hue",
    fix: "Use the opaque `bg-<hue>-tint` token instead of `bg-<hue>/N`, or reach for `Badge` — a translucent fill contrasts against whatever is behind the element, not against `--surface`, which is the only background the palette's ratios were computed for (docs/design/forms-and-controls.md). A line that genuinely means the translucent form says `diveday:allow-tinted-ink: <why>`.",
    clean: "tinted-ink: no coloured text sits on a translucent fill of its own hue",
  },
  {
    id: "type-ramp",
    holds: holdsRamp,
    find: (source, file) => [...findSectionRungDrift(file, source), ...findRampSpellings(source)],
    heading: "Type-ramp violations",
    fix: "Headings take a named level from src/components/ui/typography.ts — PAGE_TITLE_CLASS, SHELL_TITLE_CLASS, DISPLAY_TITLE_CLASS, BANNER_TITLE_CLASS, LEAD_TITLE_CLASS, SUB_TITLE_CLASS, SECTION_TITLE_CLASS, ITEM_TITLE_CLASS, or one of the four FIGURE_* levels. A genuinely off-ramp heading says `diveday:allow-type-ramp: <why>` on the line or the line above.",
    clean: "type-ramp: the ramp is closed",
  },
  {
    id: "logical-properties",
    holds: (file) => under(LOGICAL_ROOTS)(file) && isSourceFile(file),
    find: (source) => physicalUtilitiesInSource(source),
    ratchet: true,
    heading: "Physical directional utilities",
    fix: "Logical properties follow the writing direction: ms-/me-, ps-/pe-, start-/end-, text-start/text-end, border-s/border-e, rounded-s/rounded-e. See docs/design/principles.md.",
  },
  {
    id: "exit-curves",
    holds: (file) => posix(file) === STYLESHEET,
    find: (css) => findExitCurveViolations(css).map((v) => ({ line: v.line, text: v.declaration })),
    heading: `Exit animations that do not leave on \`${EXIT_CURVE}\``,
    fix: `An exit on \`var(--ease-out-soft)\` front-loads its travel and reads as a jump, a pause and a hard cut — the arrival curve on a departure (docs/design/principles.md section 5). Use \`${EXIT_CURVE}\`; leave the duration alone. An exit written as \`animation-name:\` splits the keyframe from its curve across two declarations; write the \`animation:\` shorthand. A keyframe that names itself an exit and genuinely is not one says \`diveday:allow-exit-curve: <why>\` on the declaration or the line above it.`,
    clean: `exit-curves: every exit animation in ${STYLESHEET} runs on ${EXIT_CURVE}`,
  },
];

const LOGICAL_NOTE =
  "Physical directional utilities still in components, per file. Written by `node scripts/check-styles.mjs --write`. This number may only go down — see scripts/check-styles.mjs. Use ms-/me-/ps-/pe-/start-/end-/text-start/text-end instead.";

async function ratchetProblems(rule, details, vanished) {
  const { counts: baseline, exists } = await readCounts(ROOT, rule.id);
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    if (vanished.length > 0) {
      console.error(
        `Refusing to write a baseline from an incomplete scan: ${vanished.length} file(s) disappeared mid-run (${vanished.join(", ")}). Re-run on a settled tree.`,
      );
      process.exit(1);
    }
    process.exit(
      await bankCounts({
        root: ROOT,
        guard: rule.id,
        script: "check-styles",
        counts: details,
        allowed: baseline,
        exists,
        note: LOGICAL_NOTE,
        refusal: "The ratchet only turns one way — use the logical utility instead",
        absorb,
        summary: (files, total) => `${files} files, ${total} utilities`,
      }),
    );
  }
  const problems = [];
  for (const [file, hits] of details) {
    const allowed = baseline[file];
    if (allowed === undefined) {
      const sample = hits
        .slice(0, 5)
        .map((hit) => `\n    ${file}:${hit.line}  ${hit.text} → ${hit.logical}`);
      problems.push(
        `${file}: ${hits.length} physical directional utilit${hits.length === 1 ? "y" : "ies"} in a file with no baseline entry.${sample.join("")}`,
      );
    } else if (hits.length > allowed) {
      problems.push(
        `${file}: ${hits.length} physical directional utilities, baseline allows ${allowed}. Use the logical twin instead of raising the number.`,
      );
    } else if (hits.length < allowed) {
      problems.push(
        `${file}: down to ${hits.length} from ${allowed} — lower the baseline in this change (\`node scripts/check-styles.mjs --write\`).`,
      );
    }
  }
  for (const file of staleBaselineEntries(baseline, { details, vanished })) {
    problems.push(
      `${file}: clean or gone — remove its baseline entry (\`node scripts/check-styles.mjs --write\`).`,
    );
  }
  return problems;
}

function argAfter(flag) {
  const index = process.argv.indexOf(flag);
  return index === -1 ? null : (process.argv[index + 1] ?? "");
}

async function main() {
  const { sources, vanished } = await readTree(
    ["src"],
    listUnder(ROOT),
    (file) => readFile(path.join(ROOT, file), "utf8"),
    (file) => isSourceFile(file) || posix(file) === STYLESHEET,
  );
  const tokens = definedColorTokens(sources.get(path.normalize(STYLESHEET)) ?? "");
  if (vanished.length > 0) {
    console.warn(
      `styles: skipped ${vanished.length} file(s) that disappeared between the walk and the read — ${vanished.join(", ")}. Re-run on a settled tree to have them counted.`,
    );
  }

  const report = argAfter("--report");
  const only = argAfter("--only") ?? report;
  const rules = only === null ? RULES : RULES.filter((rule) => rule.id === only);
  if (rules.length === 0) {
    console.error(
      `styles: no rule named "${only}"; the rules are ${RULES.map((r) => r.id).join(", ")}`,
    );
    process.exit(1);
  }

  const failures = [];
  const clean = [];
  for (const rule of rules) {
    const details = new Map(
      [...findAll(sources, rule.holds, (source, file) => rule.find(source, file, { tokens }))].map(
        ([file, hits]) => [posix(file), hits],
      ),
    );
    if (report !== null) {
      const prefix = process.argv[process.argv.indexOf("--report") + 2] ?? "";
      let shown = 0;
      for (const [file, hits] of [...details].sort(([a], [b]) => a.localeCompare(b))) {
        if (!file.startsWith(prefix)) continue;
        console.log(`\n${file} (${hits.length})`);
        for (const hit of hits) console.log(`  ${hit.line}\t${hit.text}`);
        shown += hits.length;
      }
      console.log(`\n${shown} ${rule.id} hits under "${prefix || "src"}"`);
      process.exit(0);
    }
    if (rule.ratchet) {
      const problems = await ratchetProblems(
        rule,
        details,
        vanished.map((file) => posix(file)).filter((file) => rule.holds(file)),
      );
      if (problems.length > 0) {
        failures.push(`${rule.heading}:\n${problems.map((p) => `- ${p}`).join("\n")}\n${rule.fix}`);
      } else {
        const total = [...details.values()].reduce((sum, hits) => sum + hits.length, 0);
        clean.push(
          `logical-properties: layout stays direction-agnostic — ${total} grandfathered physical utilities across ${details.size} files, none added`,
        );
      }
      continue;
    }
    if (details.size === 0) {
      clean.push(rule.clean);
      continue;
    }
    const lines = [...details].flatMap(([file, hits]) =>
      hits.map((hit) => `- ${file}:${hit.line}: ${hit.text.slice(0, 140)}`),
    );
    failures.push(`${rule.heading}:\n${lines.join("\n")}\n${rule.fix}`);
  }

  if (failures.length > 0) {
    console.error(failures.join("\n\n"));
    process.exit(1);
  }
  console.log(clean.join("\n"));
}

if (import.meta.main) await main();
