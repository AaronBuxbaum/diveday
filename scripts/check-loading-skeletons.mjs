import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { appFiles, blankComments, pageRoutes, withoutComments } from "./source-tree.mjs";
import { renderedPageSource } from "./staff-page-declaration.mjs";

/**
 * Every route paints instantly as a picture of itself: each `page.tsx` claims `instant = true`
 * and ships a sibling `loading.tsx` at the page's own width, and no layout is async unless it is
 * a known blocking shell (ADR 20260804-instant-navigation).
 *
 * One walk of the route tree holds four things:
 *
 * 1. **A skeleton per page.** Next falls back to the nearest *ancestor* `loading.tsx` when a
 *    segment has none, so a missing file paints a picture of a different page. A route with no
 *    ancestor boundary at all goes in `SKELETON_EXEMPT` with its reason.
 * 2. **The skeleton's width is the page's** (`docs/design/principles.md` §10). A pair is compared
 *    on the first `mx-auto w-full max-w-*` container each file spells and on the widths its
 *    `<StaffPage>` calls declare. A page that delegates its container to a component is counted
 *    as delegated, and a pair that spells no width owns none; the counts print on success.
 *    A staff page comes in two widths, `reading` and `full`
 *    (`src/app/shop/[shopSlug]/_components/staff-page.ts`): any other `max-w-<n>xl` in a staff
 *    page or skeleton must be on `ALLOWED`, and a `<main>` under a staff `_components` folder may
 *    not spell its own.
 * 3. **No hand-drawn bar** (ADR 20261104-loading-face-is-the-primitives-pending-face): a
 *    `loading.tsx` spells neither `bg-surface-sunken` nor `animate-pulse`.
 * 4. **Instant navigation.** A page claims `instant = true` under a `loading.tsx` or its own
 *    `<Suspense>`, except the complete-HTML pages in `BLOCKING_PAGES`; a layout is never async
 *    unless it is in `BLOCKING_LAYOUTS` and says `instant = false`. `next build` is the real
 *    gate for a blocking shell; this names the cause in seconds.
 *
 * Comments are read out first, so a docblock may say what a width used to be.
 *
 * @guard loading-skeletons
 * @rule surfaces
 */

const ROOT = process.cwd();
export const APP = "src/app";
export const SHOP = "src/app/shop/[shopSlug]";

export const SKELETON_EXEMPT = {
  "sign-in":
    "Complete native auth-form HTML, without a streaming skeleton (ADR 20261026-pending-sign-in-challenge).",
};

// Built whole before anybody visits, so nothing is ever drawn meanwhile (ADR 20270102-marketing-pages-built-per-language).
const BUILT_AHEAD = "(marketing)";
const ANSWERS_PER_VISIT = `${BUILT_AHEAD}/(live)`;
const within = (where, folder) => where === folder || where.startsWith(`${folder}/`);
export const isBuiltAhead = (where) =>
  within(where, BUILT_AHEAD) && !within(where, ANSWERS_PER_VISIT);

export const BLOCKING_PAGES = new Set(["sign-in/page.tsx"]);

/**
 * Layouts allowed to be async, each because something in them must resolve before `{children}`
 * renders and no `<Suspense>` can sit between the two. Adding to this list is a decision.
 */
export const BLOCKING_LAYOUTS = new Set([
  // Removing it turned three Playwright specs intermittently red on CI and
  // never locally, in hydration-shaped ways (ADR
  // 20260803-instant-opt-out-placement).
  "shop/[shopSlug]/trips/[id]/layout.tsx",
]);

/** Every in-page `max-w-<n>xl` a staff page or skeleton may spell: path under `SHOP` → count and why. */
export const ALLOWED = new Map([
  ["orders/page-body.tsx", { count: 1, why: "a paragraph's measure under the orders ledger" }],
  ["settings/export/page-body.tsx", { count: 4, why: "four paragraphs' measure" }],
  [
    "dive-sites/[id]/page-body.tsx",
    { count: 1, why: "the delete confirmation's paragraph measure" },
  ],
  [
    "trips/[id]/manifest/loading.tsx",
    { count: 1, why: "the stage strip's five taps, as the manifest draws them" },
  ],
]);

export const ALLOWED_COMPONENT_MAINS = new Map();

const WIDTH_CLASS = /max-w-[0-9]xl/g;
const MAIN_WIDTH = /<main\b[^>]*\bmax-w-[0-9]xl/g;

/**
 * The width of the first `mx-auto w-full max-w-*` container in `source`, or
 * null when the file declares none — either because it owns no width (a
 * layout above it does) or because it delegates its container to a component.
 */
export function containerWidth(source) {
  const match = source.match(/mx-auto\s+w-full\s+(max-w-[\w[\]./-]+)/);
  return match ? match[1] : null;
}

/** The widths a file's `<StaffPage>` calls declare, `reading` when left out. */
export function staffPageWidths(source) {
  return [...blankComments(source).matchAll(/<StaffPage\b([^>]*)>/g)].map(([, attrs]) => {
    const width = /\bwidth="(\w+)"/.exec(attrs);
    return width ? width[1] : "reading";
  });
}

/** A page and its skeleton drawing the shell at different widths. */
export function pairProblems(where, pageSource, loadingSource) {
  const page = new Set(staffPageWidths(pageSource));
  const loading = new Set(staffPageWidths(loadingSource));
  if (page.size === 0 || loading.size === 0) return [];
  const same = page.size === loading.size && [...page].every((width) => loading.has(width));
  return same
    ? []
    : [`${where}: page.tsx is ${[...page].join("/")}, loading.tsx is ${[...loading].join("/")}`];
}

function countProblems(where, found, allowed, refusal) {
  if (found.length > allowed) {
    const [what, fix] = refusal(found);
    return [`${where}: ${found.length} ${what}, ${allowed} allowed — ${fix}`];
  }
  if (found.length < allowed) {
    return [`${where}: the allowlist expects ${allowed} and finds ${found.length}; shrink it`];
  }
  return [];
}

/** What is wrong with one staff page or skeleton, `where` being its path under `SHOP`. */
export function fileProblems(where, source) {
  return countProblems(
    where,
    blankComments(source).match(WIDTH_CLASS) ?? [],
    ALLOWED.get(where)?.count ?? 0,
    (found) => [
      `\`max-w-<n>xl\` (${[...new Set(found)].join(", ")})`,
      'a staff page is <StaffPage width="reading" | "full">',
    ],
  );
}

/** What is wrong with one `_components` file: a `<main>` that sets its own width. */
export function componentProblems(where, source) {
  return countProblems(
    where,
    blankComments(source).match(MAIN_WIDTH) ?? [],
    ALLOWED_COMPONENT_MAINS.get(where)?.count ?? 0,
    () => [
      "`<main>` with its own `max-w-<n>xl`",
      'a view that is a page draws <StaffPage width="reading" | "full">',
    ],
  );
}

export function skeletonLiteralCount(source) {
  return (withoutComments(source).match(/bg-surface-sunken|animate-pulse/g) ?? []).length;
}

/** Per-file literal counts for every `loading.tsx` under `src/app`, zero-count files left out. */
export async function skeletonLiteralCounts(root = ROOT) {
  const counts = {};
  for (const file of await appFiles(root, APP)) {
    if (path.basename(file) !== "loading.tsx") continue;
    const count = skeletonLiteralCount(await readFile(path.join(root, file), "utf8"));
    if (count > 0) counts[file.split(path.sep).join("/")] = count;
  }
  return counts;
}

/**
 * What one page is missing. `boundaryAbove` says whether its segment or one
 * above it has a `loading.tsx`.
 */
export function pageProblems(where, source, boundaryAbove) {
  const code = withoutComments(source);
  if (/\b(permanentRedirect|redirect)\(/.test(code) && !code.includes("return (")) return [];
  const problems = [];
  if (BLOCKING_PAGES.has(where)) {
    if (!/export const instant\s*=\s*false/.test(code))
      problems.push(`${where}: complete-HTML page must declare instant = false`);
    if (code.includes("<Suspense"))
      problems.push(`${where}: streaming the sign-in form prevents native no-JavaScript use`);
    return problems;
  }
  if (isBuiltAhead(where)) {
    const instant = !where.includes("[");
    if (!new RegExp(`export const instant\\s*=\\s*${instant}`).test(code))
      problems.push(`${where}: a page built ahead declares instant = ${instant}`);
    return problems;
  }
  if (!/export const instant\s*=\s*true/.test(code)) {
    problems.push(`${where}: no \`export const instant = true\` — see ADR 20260804`);
  }
  if (!code.includes("<Suspense") && !boundaryAbove) {
    problems.push(`${where}: no loading.tsx in this segment or above, and no <Suspense> inside`);
  }
  return problems;
}

const WAITS_FOR_THE_VISITOR =
  /<Suspense|from "(?:next\/headers|@\/i18n\/request|@\/db\/accounts\/auth)"|\bconnection\(\)/;

export function builtAheadProblems(where, source) {
  if (!isBuiltAhead(where)) return [];
  if (path.basename(where) === "loading.tsx")
    return [`${where}: a page built ahead has nothing to wait for; delete its loading.tsx`];
  const waits = withoutComments(source).match(WAITS_FOR_THE_VISITOR);
  if (!waits) return [];
  return [
    `${where}: ${waits[0]} makes a page built ahead wait for the app. Take the language as a prop, read the visitor in the browser, or move the page under ${ANSWERS_PER_VISIT}`,
  ];
}

/** What one layout is doing wrong, against the blocking shells allowed. */
export function layoutProblems(where, source, blocking = BLOCKING_LAYOUTS) {
  const code = withoutComments(source);
  const isAsync = /export default async function/.test(code);
  const optsOut = /export const instant\s*=\s*false/.test(code);
  const problems = [];
  if (isAsync && !blocking.has(where)) {
    problems.push(
      `${where}: async layout. A layout wraps {children}, so nothing can Suspend between them and this costs every route below it its static shell. Move the read into an async child inside its own <Suspense>, or add it to BLOCKING_LAYOUTS in scripts/check-loading-skeletons.mjs with a reason.`,
    );
  }
  if (optsOut && !blocking.has(where)) {
    problems.push(`${where}: declares instant = false but is not a known blocking shell`);
  }
  if (blocking.has(where) && !optsOut) {
    problems.push(`${where}: listed as a blocking shell but does not declare instant = false`);
  }
  return problems;
}

const posix = (file) => file.split(path.sep).join("/");

/** Every instant-navigation problem in the route tree under `root`, and how much was read. */
export async function instantProblems(root = ROOT) {
  const pages = await pageRoutes(root, APP);
  const layouts = (await appFiles(root, APP)).filter(
    (file) => path.basename(file) === "layout.tsx",
  );
  const problems = [];
  if (pages.length < 40) problems.push(`found only ${pages.length} pages; the walk is broken`);
  if (layouts.length < 5) problems.push(`found only ${layouts.length} layouts; the walk is broken`);
  for (const { page, hasAbove } of pages) {
    const source = await readFile(path.join(root, page), "utf8");
    problems.push(
      ...pageProblems(posix(path.relative(APP, page)), source, hasAbove("loading.tsx")),
    );
  }
  for (const file of await appFiles(root, `${APP}/${BUILT_AHEAD}`)) {
    if (/\.test\.tsx?$/.test(file)) continue;
    const source = await readFile(path.join(root, file), "utf8");
    problems.push(...builtAheadProblems(posix(path.relative(APP, file)), source));
  }
  for (const file of layouts) {
    const source = await readFile(path.join(root, file), "utf8");
    problems.push(...layoutProblems(posix(path.relative(APP, file)), source));
  }
  return { problems, pages: pages.length, layouts: layouts.length };
}

/** Every staff-width problem under `root`, and how many files and shells were read. */
export async function staffWidthProblems(root = ROOT) {
  const staff = (await appFiles(root, APP))
    .filter((file) => file.startsWith(SHOP + path.sep))
    .map((file) => posix(path.relative(SHOP, file)));
  const sources = new Map();
  for (const where of staff.filter((file) => /(^|\/)(page|page-body|loading)\.tsx$/.test(file))) {
    sources.set(where, await readFile(path.join(root, SHOP, where), "utf8"));
  }
  const components = staff.filter(
    (file) =>
      file.split("/").includes("_components") && /\.tsx$/.test(file) && !file.includes(".test."),
  );
  const problems = [];
  if (sources.size < 80) problems.push(`found only ${sources.size} files; the walk is broken`);
  for (const [where, source] of sources) problems.push(...fileProblems(where, source));
  for (const where of ALLOWED.keys()) {
    if (!sources.has(where)) problems.push(`${where}: on the allowlist but not found`);
  }
  if (components.length < 100) {
    problems.push(`found only ${components.length} component files; the walk is broken`);
  }
  for (const where of components) {
    problems.push(
      ...componentProblems(where, await readFile(path.join(root, SHOP, where), "utf8")),
    );
  }
  for (const where of ALLOWED_COMPONENT_MAINS.keys()) {
    if (!components.includes(where)) problems.push(`${where}: on the allowlist but not found`);
  }
  let shells = 0;
  for (const source of sources.values()) shells += staffPageWidths(source).length;
  return { problems, files: sources.size, components: components.length, shells };
}

async function skeletonProblems(root = ROOT) {
  const pages = await pageRoutes(root, APP);
  const missing = [];
  const mismatched = [];
  const staleExemptions = [];
  const counts = { builtAhead: 0, compared: 0, delegated: 0, unconstrained: 0 };
  for (const { page, directory, route, has } of pages) {
    const exemptReason = Object.hasOwn(SKELETON_EXEMPT, route) ? SKELETON_EXEMPT[route] : null;
    if (!has("loading.tsx")) {
      if (isBuiltAhead(route)) counts.builtAhead += 1;
      else if (exemptReason === null) missing.push(page);
      continue;
    }
    if (exemptReason !== null) staleExemptions.push(route);
    const pageSource = await renderedPageSource(root, page);
    const loadingSource = await readFile(path.join(root, directory, "loading.tsx"), "utf8");
    mismatched.push(...pairProblems(posix(page), pageSource, loadingSource));
    const pageWidth = containerWidth(pageSource);
    const loadingWidth = containerWidth(loadingSource);
    if (pageWidth === null && loadingWidth === null) counts.unconstrained += 1;
    else if (pageWidth === null) counts.delegated += 1;
    else {
      counts.compared += 1;
      if (pageWidth !== loadingWidth) {
        mismatched.push(
          `${page}\n    page: ${pageWidth}    loading.tsx: ${loadingWidth ?? "(none)"}`,
        );
      }
    }
  }
  return { pages: pages.length, missing, mismatched, staleExemptions, ...counts };
}

const list = (items) => items.map((item) => `- ${item}`).join("\n");

async function main() {
  const skeletons = await skeletonProblems();
  const instant = await instantProblems();
  const widths = await staffWidthProblems();
  const literals = Object.entries(await skeletonLiteralCounts());
  const failures = [];

  if (literals.length > 0) {
    failures.push(
      `Hand-drawn skeleton bars in a loading.tsx:\n${list(literals.map(([file, count]) => `${file}: ${count}`))}
A loading face is the page's own primitives, pending, so it cannot drift from the page: <ShopPageHeader pending>, <SectionCard pending>, <ShopStat pending>, and <Bone> / <Pending> from src/components/ui/pending.tsx for a line of words and the pulse. Neither bg-surface-sunken nor animate-pulse is spelled in a loading.tsx (ADR 20261104-loading-face-is-the-primitives-pending-face).`,
    );
  }
  if (skeletons.missing.length > 0) {
    failures.push(
      `Routes with no sibling loading.tsx:\n${list(skeletons.missing)}
Each of these paints the nearest ancestor loading.tsx instead, which is a picture of a different page. Add a loading.tsx beside the page, shaped like its body and at its width — copy the idiom from a neighbour such as src/app/shop/[shopSlug]/orders/loading.tsx (a <Pending> wrapper, <ShopPageHeader pending>, <SectionCard pending> shells, <Bone> lines, never a spinner). A route that genuinely needs none goes in SKELETON_EXEMPT in this script with its reason.`,
    );
  }
  if (skeletons.mismatched.length > 0) {
    failures.push(
      `Skeletons whose width does not match their page:\n${list(skeletons.mismatched)}
docs/design/principles.md section 10: a route's loading.tsx wears the exact same width as its page, because a skeleton narrower or wider than what replaces it is a sideways layout jump on every navigation into the route.`,
    );
  }
  if (skeletons.staleExemptions.length > 0) {
    failures.push(
      `SKELETON_EXEMPT entries for routes that now have a loading.tsx:\n${list(skeletons.staleExemptions)}
Drop them from SKELETON_EXEMPT in this script.`,
    );
  }
  if (instant.problems.length > 0) {
    failures.push(`Routes that can lose instant navigation:\n${list(instant.problems)}`);
  }
  if (widths.problems.length > 0) {
    failures.push(`Staff page widths outside the two:\n${list(widths.problems)}`);
  }

  if (failures.length > 0) {
    console.error(failures.join("\n\n"));
    process.exit(1);
  }

  const exempt = Object.keys(SKELETON_EXEMPT).length;
  console.log(
    `loading-skeletons: ${skeletons.pages} pages under ${APP} — ${skeletons.pages - exempt - skeletons.builtAhead} carry a loading.tsx (${exempt} exempt, ${skeletons.builtAhead} built ahead); ` +
      `widths compared on ${skeletons.compared}, ${skeletons.unconstrained} own no width, ${skeletons.delegated} delegate their container to a component; ` +
      `instant on every page (${BLOCKING_PAGES.size} complete-HTML exception), ${instant.layouts} layouts synchronous; ` +
      `${widths.files} staff pages and skeletons, ${widths.components} component files, ${widths.shells} StaffPage shells at two widths`,
  );
}

if (import.meta.main) await main();
