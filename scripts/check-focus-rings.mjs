import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { sourceFiles } from "./source-tree.mjs";

/**
 * A component under `src` draws focus with the global ring or the `focus-ring` and
 * `focus-ring-inset` utilities, never its own ring geometry under a focus variant, and never
 * switches an outline off on an element the global ring reaches unless the element's focus is drawn
 * on another box; each ring a clipping ancestor once cut keeps the class string that frees it.
 *
 * The stylesheet half (the global ring and the two utilities) is `scripts/check-stylesheet.mjs`.
 * What renders is the pixel probe's to measure; this reads class strings.
 */

const GUARD = "focus-rings";
const SRC = "src";

/** `has-[:focus-visible]:outline-2` → `["has-[:focus-visible]", "outline-2"]`: a colon in brackets stays put. */
function segments(token) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of token) {
    if (char === "[") depth++;
    if (char === "]") depth--;
    if (char === ":" && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
}

/**
 * `focus`, `focus-visible`, `focus-within`; their `peer-`, `group-` and `in-` forms; `has-` in
 * front of any of them; and any bracketed variant that names a focus pseudo-class.
 */
const FOCUS_VARIANT =
  /^(?:(?:peer|group|in)-)?(?:has-)?(?:focus(?:-visible|-within)?|\[.*:focus.*\])(?:\/[\w-]+)?$/;
/** A width or an offset, the geometry the two utilities own, negative offsets included; colour is free. */
const RING_GEOMETRY = /^!?-?(?:outline|ring)(?:-(?:\d+|\[[^\]]*\]|offset-.+|inset))?!?$/;

/** Every token in `source` that writes ring geometry under a focus variant. */
export function handDrawnRings(source) {
  return source.split(/[\s"'`{}()$,]+/).filter((token) => {
    const parts = segments(token);
    if (parts.length < 2) return false;
    return (
      RING_GEOMETRY.test(parts.at(-1) ?? "") &&
      parts.slice(0, -1).some((variant) => FOCUS_VARIANT.test(variant))
    );
  });
}

const OUTLINE_OFF = /^!?outline-(?:none|hidden|0)!?$/;
const RINGED = new Set(["a", "button", "input", "select", "textarea", "summary"]);

/**
 * `[file under src, anchor in the element's class string, the class in the same file that draws its
 * focus instead]`. Which element wears that class is pinned by the component's own rendered test.
 */
export const FOCUS_SHOWN_ELSEWHERE = [
  [
    "components/ui/table.tsx",
    "after:absolute after:inset-0",
    "focus-visible:after:focus-ring-inset",
  ],
  [
    "app/shop/[shopSlug]/settings/_components/SettingsRows.tsx",
    "after:absolute after:inset-0",
    "focus-visible:after:focus-ring-inset",
  ],
  [
    "components/ui/form.tsx",
    "} focus-visible:outline-none",
    "has-[input:focus-visible]:focus-ring",
  ],
  [
    "app/(token)/ready/[token]/_components/TipAmountPicker.tsx",
    "w-16 bg-transparent",
    "has-[:focus-visible]:focus-ring",
  ],
];

/** Comments carry class names as prose: blank them, keeping every offset. */
function withoutComments(source) {
  const blank = (text) => text.replace(/[^\n]/g, " ");
  return source
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:"'`\\])(\/\/[^\n]*)/g, (_, lead, comment) => lead + blank(comment));
}

/**
 * The JSX tag whose attributes end `before`, or `null` when the nearest tag has closed. A tag opens
 * after anything but an identifier (`useState<number>` is a generic), and a `>` outside braces that
 * is not an arrow's closes it.
 */
function openTagAround(before) {
  const open = [...before.matchAll(/(?<![\w$.])<([A-Za-z][\w.]*)[\s>]/g)].at(-1);
  if (open === undefined) return null;
  const attrs = before.slice((open.index ?? 0) + open[0].length - 1);
  let depth = 0;
  for (let index = 0; index < attrs.length; index++) {
    const char = attrs[index];
    if (char === "{") depth++;
    else if (char === "}") depth--;
    else if (char === ">" && depth === 0 && attrs[index - 1] !== "=") return null;
  }
  return open[1] ?? null;
}

/** Every outline switched off in `source`, with its tag (`null` outside one), class-string run and line. */
export function outlinesOff(source) {
  const code = withoutComments(source);
  const runs = [...code.matchAll(/"[^"\n]*"|`[^`]*`/g)];
  return [...code.matchAll(/[^\s"'`{}()$,]+/g)].flatMap((match) => {
    if (!OUTLINE_OFF.test(segments(match[0]).at(-1) ?? "")) return [];
    const at = match.index ?? 0;
    const run =
      runs.find((r) => (r.index ?? 0) <= at && at < (r.index ?? 0) + r[0].length)?.[0] ?? "";
    return [
      {
        token: match[0],
        tag: openTagAround(code.slice(0, at)),
        run,
        line: code.slice(0, at).split("\n").length,
      },
    ];
  });
}

function focusShownElsewhere(file, source, off) {
  if (off.tag !== null && /^[a-z]/.test(off.tag) && !RINGED.has(off.tag)) return true;
  return FOCUS_SHOWN_ELSEWHERE.some(
    ([where, anchor, shownBy]) =>
      file === where && off.run.includes(anchor) && withoutComments(source).includes(shownBy),
  );
}

/** The outlines switched off in `source` (`file` relative to `src`) that leave a keyboard nothing to see. */
export function outlinesRemoved(source, file) {
  return outlinesOff(source).filter((off) => !focusShownElsewhere(file, source, off));
}

/**
 * `[file under src, anchor the element's class string carries, the tokens that keep its ring
 * uncut]`: rows flush inside a clipping container take the ring inset, with the container's radius
 * where they meet its corner.
 */
export const CUT_RINGS = [
  [
    "app/shop/[shopSlug]/trips/[id]/manifest/_components/RollCallControls.tsx",
    "min-h-19",
    ["focus-visible:focus-ring-inset", "rounded-panel"],
  ],
  [
    "features/boarding/offline-manifest/ManifestList.tsx",
    "p-4 transition-colors hover:bg-surface-sunken focus-visible:bg-surface-sunken",
    ["focus-visible:focus-ring-inset", "rounded-[inherit]"],
  ],
  [
    "features/boarding/offline-manifest/ManifestList.tsx",
    "first:rounded-t-panel last:rounded-b-panel",
    [],
  ],
  [
    "components/search/CommandPalette.tsx",
    "flex w-full items-center gap-3 px-5 py-2.5",
    ["focus-visible:focus-ring-inset"],
  ],
  [
    "app/shop/[shopSlug]/dive-sites/_components/RouteEditor.tsx",
    "cursor-crosshair",
    ["focus-visible:focus-ring-inset", "rounded-t-lg"],
  ],
  [
    "app/shop/[shopSlug]/dive-sites/_components/UpcomingSiteTrips.tsx",
    "px-4 py-3 text-base hover:bg-surface-sunken",
    ["focus-visible:focus-ring-inset", "rounded-[inherit]"],
  ],
  ["components/boat-segments.ts", "focus-visible:focus-ring-inset", []],
  ["app/shop/[shopSlug]/dive-sites/_components/UpcomingSiteTrips.tsx", "last:rounded-b-panel", []],
  [
    "app/s/[shopSlug]/_components/WeekLedger.tsx",
    "absolute inset-0 z-0 rounded-inset",
    ["focus-visible:focus-ring-inset"],
  ],
  [
    "app/s/[shopSlug]/courses/page.tsx",
    "group flex gap-4 py-5",
    ["focus-visible:focus-ring-inset"],
  ],
  ["components/ui/rail.ts", "min-h-11 items-center rounded-lg px-3 py-2", []],
  ["components/ui/rail.ts", "RAIL_ROW_BOX} text-sm", ["focus-visible:focus-ring-inset"]],
  ["components/JumpNav.tsx", "focus-visible:focus-ring-inset", []],
];

/** `"…"` and `` `…` `` runs in `source` that hold `anchor` and every token in `needs`. */
export function classStringsWith(source, anchor, needs) {
  return [...source.matchAll(/"[^"\n]*"|`[^`]*`/g)]
    .map(([run]) => run)
    .filter((run) => run.includes(anchor))
    .filter((run) => {
      const tokens = new Set(run.split(/[\s"`${}]+/));
      return needs.every((token) => tokens.has(token));
    });
}

const RING_FIX =
  'Wear `focus-ring` on the stand-in a hidden control focuses through (under `has-[:focus-visible]:` or `peer-focus-visible:`), or `focus-visible:focus-ring-inset` on a row flush inside an `overflow-hidden` container (docs/design/forms-and-controls.md, "Focus rings").';
const OUTLINE_FIX =
  "An outline switched off on a control the global ring reaches leaves a keyboard user nothing to see. Delete it, or draw the focus on another box and name the element in FOCUS_SHOWN_ELSEWHERE in scripts/check-focus-rings.mjs.";

/**
 * Every problem across `files` (`[path relative to src, text]` pairs), and in the named exceptions
 * read through `readUnderSrc`.
 */
export function focusRingProblems(files, readUnderSrc) {
  const problems = [];
  for (const [file, source] of files) {
    source.split("\n").forEach((text, index) => {
      for (const token of handDrawnRings(text)) {
        problems.push(
          `${SRC}/${file}:${index + 1}: \`${token}\` draws a ring by hand. ${RING_FIX}`,
        );
      }
    });
    for (const off of outlinesRemoved(source, file)) {
      problems.push(
        `${SRC}/${file}:${off.line}: <${off.tag ?? "?"}> \`${off.token}\`. ${OUTLINE_FIX}`,
      );
    }
  }
  for (const [file, anchor] of FOCUS_SHOWN_ELSEWHERE) {
    if (!outlinesOff(readUnderSrc(file)).some((off) => off.run.includes(anchor))) {
      problems.push(
        `${SRC}/${file}: no element with "${anchor}" switches its outline off any more; delete its FOCUS_SHOWN_ELSEWHERE entry in scripts/check-focus-rings.mjs`,
      );
    }
  }
  for (const [file, anchor, needs] of CUT_RINGS) {
    if (classStringsWith(readUnderSrc(file), anchor, needs).length === 0) {
      problems.push(
        `${SRC}/${file}: no class string with "${anchor}" carries ${needs.join(", ") || "it"}; a clipping ancestor cuts this ring again. Restore it, or move the row and its CUT_RINGS entry in scripts/check-focus-rings.mjs together`,
      );
    }
  }
  return problems;
}

function main() {
  const root = path.join(process.cwd(), SRC);
  const readUnderSrc = (file) => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return "";
      throw error;
    }
  };
  const files = sourceFiles(root).map((file) => [
    path.relative(root, file).split(path.sep).join("/"),
    readFileSync(file, "utf8"),
  ]);
  const problems = focusRingProblems(files, readUnderSrc);
  if (problems.length > 0) {
    console.error(`${GUARD}:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`${GUARD}: no component draws its own ring or switches a reached outline off`);
}

if (import.meta.main) main();
