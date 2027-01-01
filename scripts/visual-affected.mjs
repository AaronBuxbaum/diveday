#!/usr/bin/env node
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { collectVisualSources } from "./check-route-coverage.mjs";
import { listedTests, testListLine } from "./e2e-shard.mjs";
import { gitReader } from "./stack-map.mjs";
import { changedLinesByFile, moduleIndex, readModules } from "./symbol-reach.mjs";
import {
  captureSpans,
  captureText,
  changedLines,
  covers,
  editedCaptures,
  editedHelpers,
  HARNESS_MODULES,
  HELPER_MODULES,
  helperBodies,
  literalPaths,
} from "./visual-capture-source.mjs";
import { changedRoutes } from "./visual-diff-reach.mjs";
import { visualSpecs } from "./visual-specs.mjs";

// Which visual captures a pull request can move, so a layer that moves nothing visual stops
// re-photographing every surface. This narrows the capture on `pull_request` only:
//
//   all       — a push to main, the nightly, a dispatch: every capture, published as the
//               baseline the next commit compares against. Never narrowed.
//   affected  — a pull request: the captures whose test visits a route the diff can reach, plus a
//               fixed smoke set. The diff is taken against the fork point from the default branch
//               (the commit reg-suit's expected key names), so a stacked layer includes every
//               layer beneath it.
//
// A diff this cannot bound captures everything, so narrowing only removes captures nothing could
// have moved: the e2e harness, the visual plumbing in `scripts/` and CI, the seed orchestrator
// (`src/db/seed/index.ts`), the catalog seed and dev credentials, a stylesheet, a root config that
// shapes the build, a renderer dependency, and a module that runs for every page.
//
// Light mode only on a pull request (`--light-only`): dark captures are the baseline's own unless
// the diff touches a colour token or theme module ({@link THEME}).
//
// Everything else is bounded:
//
//   - inert: docs, playbooks, infra, unit tests, functional specs, snapshots, migrations, the
//     lockfile, and root files the build never reads;
//   - `package.json`: inert unless a dependency, a renderer dev dependency, or a build script changed;
//   - a locale bundle: the keys whose value changed, mapped to the modules that name them;
//   - a `public/` asset: the modules that name its path (or its folder, for a slug-built path);
//   - a visual spec: the captures whose lines changed, and those calling a helper whose lines changed;
//   - a schema module: its changed tables, followed name by name to the readers and on to the pages
//     (`dataReach`); a seed scenario: the tables its changed code writes, followed the same way.
//     Neither walk passes through a seed module, since the demo action that runs the seed is
//     imported by every public page;
//   - a module: its changed lines, followed name by name to the pages that read them
//     (`symbol-reach.mjs`; a layout's reach is every page beneath it); a module no page reads
//     moves nothing, and a not-found or error page moves only the captures that show one.
//
// A capture's routes are read from its own source: its test lines and the bodies of the helpers it
// calls, transitively. It is picked when a route it names is the changed route or an ancestor of
// it, or, for a layout change, a descendant. A capture naming no route is always picked.
//
// The narrowed set is finished in `visual-report` (`scripts/visual-compare.mjs
// --fill-from-expected`): every surface not captured is copied from the expected snapshot so it
// reads as unchanged rather than deleted. A pull request's snapshot is never a baseline, so the
// copies never stand in for pixels anyone compares against.
//
//   node scripts/visual-affected.mjs --list <playwright --list json> --out <filtered json>
//        [--base <ref>] [--all] [--light-only] [--github-output] [--grep <file>]
//
// `--light-only` drops every dark-mode capture unless the diff touches {@link THEME}; `mode` is
// then `light` when the diff was unbounded, and `visual-report` fills the dark ones from the
// baseline. With no versioned baseline to fill from, CI selects every capture instead.
// `--grep` writes a Playwright `--grep` for the chosen captures in light mode only.

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The visual run's shard count when it captures everything. */
export const FULL_SHARDS = 12;

/** Captures every pull request runs whatever it changed, so a narrowed run still proves the harness, fonts and both colour schemes render. */
export const SMOKE = [
  /› the day spine renders true to the design \(/,
  /› the landing page renders true to the design \(/,
  /› the public schedule renders true to the design \(/,
  /› a trip's manifest renders true to the design \(/,
  /› the sign-in page renders true to the design \(/,
];

/** Colour tokens and theme modules: a pull request touching one captures dark mode too (main captures both, other pull requests light only). */
export const THEME =
  /^(?:src\/app\/globals\.css|src\/lib\/shop-setup\/brand\.ts|src\/components\/BrandStyle\.tsx|src\/app\/_brand\/colors\.ts|postcss\.config\.mjs)$/;

/** A dark-mode capture, by the describe its title carries (`dark mode`, `dark mode — …`). */
const DARK = / › dark mode(?: [^›]*)? › /;

/**
 * The selection. Returns `{ mode: "all", why }` or `{ mode: "affected", lines, why }`, where
 * `lines` is the set of `--test-list` lines to capture. `context` is {@link changedRoutes}'s;
 * `visualLines` the new-side lines a diff changes in the visual spec `file` (whose text is `source`),
 * and `helperEdits` the same for each helper module, by path: `{ lines, source }`.
 */
export function selectCaptures({
  changed,
  graph,
  report,
  source,
  helpers,
  context = {},
  visualLines,
  helperEdits = new Map(),
  visualSources = new Map(),
  file = "the visual spec",
  reach = changedRoutes(changed, graph, context),
}) {
  if (reach.all) return { mode: "all", why: reach.all };
  const spans = captureSpans(report, source.split("\n"), visualSources);
  const missing = spans.find((span) => span.sourceMissing);
  if (missing)
    return { mode: "all", why: `${missing.file} was not read for its capture locations` };
  const edits = { at: new Set(), helpers: new Set() };
  if (reach.visualSpec) {
    if (!visualLines) return { mode: "all", why: `${file} changed in lines not read` };
    const edited = editedCaptures(
      spans.filter((span) => span.file === span.rootFile),
      source,
      visualLines,
      file,
    );
    if (edited.all) return { mode: "all", why: edited.all };
    for (const at of edited.at ?? []) edits.at.add(at);
    for (const name of edited.helpers ?? []) edits.helpers.add(name);
  }
  for (const module of reach.helpersEdited ?? []) {
    const edit = helperEdits.get(module);
    if (!edit?.lines || edit.source === undefined) {
      return { mode: "all", why: `${module} changed in lines not read` };
    }
    const touched = editedHelpers(edit.source, edit.lines, module);
    if (touched.all) return { mode: "all", why: touched.all };
    for (const name of touched.helpers ?? []) edits.helpers.add(name);
  }
  const lines = new Set();
  const why = new Map();
  for (const span of spans) {
    if (SMOKE.some((pattern) => pattern.test(span.line))) {
      lines.add(span.line);
      why.set(span.line, "smoke");
      continue;
    }
    const localHelpers = helperBodies(visualSources.get(span.file) ?? "");
    const read = captureText(span.text, new Map([...helpers, ...localHelpers]));
    const helper = [...read.names].find((name) => edits.helpers.has(name));
    if ((span.file === span.rootFile && edits.at.has(span.at)) || helper) {
      lines.add(span.line);
      why.set(span.line, helper ? `calls ${helper}, which changed` : "its lines changed");
      continue;
    }
    const named = literalPaths(read.text);
    const boundary = (reach.boundaries ?? []).find(
      ({ route, boundary: kind }) =>
        new RegExp(kind === "error" ? String.raw`\berror\b` : "not[- ]found", "i").test(
          span.text,
        ) &&
        (route === "/" || [...named].some((visited) => covers(route, visited))),
    );
    if (boundary) {
      lines.add(span.line);
      why.set(
        span.line,
        `shows ${boundary.route === "/" ? "" : boundary.route}/${boundary.boundary}`,
      );
      continue;
    }
    if (named.size === 0) {
      lines.add(span.line);
      why.set(span.line, "names no route");
      continue;
    }
    for (const changedRoute of reach.routes ?? []) {
      const hit = [...named].find(
        (visited) =>
          covers(visited, changedRoute.route) ||
          (changedRoute.broad && covers(changedRoute.route, visited)),
      );
      if (hit) {
        lines.add(span.line);
        why.set(span.line, `${hit} → ${changedRoute.route}`);
        break;
      }
    }
  }
  return { mode: "affected", lines, why };
}

/** `report` with only the specs `keep` names, and no suite left empty. */
export function filterReport(report, keep) {
  function prune(suite, titles, file) {
    const specs = (suite.specs ?? []).filter((spec) =>
      keep.has(testListLine(spec.file ?? file, [...titles, spec.title])),
    );
    const suites = (suite.suites ?? [])
      .map((child) => prune(child, [...titles, child.title], file))
      .filter((child) => child.specs.length > 0 || child.suites.length > 0);
    return { ...suite, specs, suites };
  }
  return {
    ...report,
    suites: (report.suites ?? [])
      .map((suite) => prune(suite, [], suite.file))
      .filter((suite) => suite.specs.length > 0 || suite.suites.length > 0),
  };
}

// These suites assert capture plumbing, geometry, or PDF rendering without publishing PNGs.
const NO_SCREENSHOT_SPEC_FILES = new Set([
  "visual-capture-harness.spec.ts",
  "visual-consistency.spec.ts",
  "visual-print-departure-paper.spec.ts",
]);

const NO_SCREENSHOT_TESTS = new Map([
  [
    "visual-audit-remaining-expanded.ts",
    new Set(["the party link disclosure shows the complete claim URL"]),
  ],
  [
    "visual-print.spec.ts",
    new Set(["every sheet of an expanded crew rota renders context and warning ink"]),
  ],
  [
    "visual-staff-today.spec.ts",
    new Set(["grouped departure links have a usable touch target and keyboard focus"]),
  ],
]);

/** Test IDs for planned visual tests that must produce at least one PNG. */
export function expectedCaptureTestIds(report) {
  const ids = [];
  function walk(suite, file) {
    const suiteFile = suite.file ?? file;
    for (const spec of suite.specs ?? []) {
      const specFile = path.basename(spec.file ?? suiteFile);
      if (
        NO_SCREENSHOT_SPEC_FILES.has(specFile) ||
        NO_SCREENSHOT_TESTS.get(specFile)?.has(spec.title)
      ) {
        continue;
      }
      if (typeof spec.id !== "string" || spec.id.length < 1 || spec.id.length > 512) {
        throw new Error(`visual capture plan has no stable Playwright test ID: ${specFile}`);
      }
      ids.push(spec.id);
    }
    for (const child of suite.suites ?? []) walk(child, suiteFile);
  }
  for (const suite of report?.suites ?? []) walk(suite, suite.file ?? "");
  if (ids.length === 0 || new Set(ids).size !== ids.length) {
    throw new Error("visual capture plan must contain unique screenshot test IDs");
  }
  return ids.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * How many shards a selection needs: as many as keep each near the full run's per-shard weight,
 * never more than {@link FULL_SHARDS} and never more than there are captures to deal.
 */
export function shardCount(lines, durations) {
  const all = Object.values(durations).filter((ms) => Number.isFinite(ms) && ms > 0);
  if (all.length === 0) return Math.max(1, Math.min(FULL_SHARDS, lines.length));
  const mean = all.reduce((sum, ms) => sum + ms, 0) / all.length;
  const perShard = all.reduce((sum, ms) => sum + ms, 0) / FULL_SHARDS;
  const weight = lines.reduce((sum, line) => sum + (durations[line] ?? mean), 0);
  return Math.max(1, Math.min(FULL_SHARDS, lines.length, Math.ceil(weight / perShard)));
}

function option(args, name) {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
}

/** `src/` text by path, tests left out: where a message key or an asset path is named. */
export function readSources(root = ROOT) {
  const sources = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (
        /\.(?:ts|tsx|mts|mjs|js|jsx|json|css)$/.test(rel) &&
        !/\.test\.[^/]+$/.test(rel) &&
        !/^src\/i18n\/locales\//.test(rel)
      ) {
        sources.set(rel, readFileSync(path.join(root, rel), "utf8"));
      }
    }
  };
  walk("src");
  return sources;
}

/**
 * Everything {@link selectCaptures} reads from git and the tree, for a diff from `forkPoint` to
 * HEAD: the changed paths, the {@link changedRoutes} context, and the changed lines of the e2e
 * helpers (each visual spec's own are read per file, in {@link selectCaptureFiles}).
 */
export function diffContext({ root = ROOT, git = gitReader(root), forkPoint }) {
  const names = git(["diff", "--name-only", forkPoint, "HEAD"]);
  if (names === null) return null;
  const read = (file) => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch {
      return null;
    }
  };
  const nextConfig = read("next.config.ts") ?? "";
  const configImports = [...nextConfig.matchAll(/from\s+["']\.\/(src\/[^"']+)["']/g)].flatMap(
    ([, spec]) => [".ts", ".tsx", "/index.ts"].map((ext) => spec + ext),
  );
  const lines = (file) => {
    const text = git(["diff", "-U0", "--no-color", forkPoint, "HEAD", "--", file]);
    return text === null ? undefined : changedLines(text);
  };
  return {
    changed: names.split("\n").filter(Boolean),
    context: {
      before: (file) => git(["show", `${forkPoint}:${file}`]),
      after: read,
      sources: readSources(root),
      configImports,
      lines: changedLinesByFile(
        git(["diff", "-U0", "--no-color", forkPoint, "HEAD", "--", "src"]) ?? "",
      ),
      modules: moduleIndex(readModules(root)),
    },
    helperEdits: new Map(
      HELPER_MODULES.map((file) => [file, { lines: lines(file), source: read(file) ?? undefined }]),
    ),
  };
}

/** A Playwright `--grep` for `lines`' light-mode captures only: the cheap local pass, since every capture waits for the state it photographs. */
export function lightGrep(lines) {
  const titles = [...lines]
    .filter((line) => / › light mode(?: [^›]*)? › /.test(line))
    .map((line) =>
      line
        .split(" › ")
        .at(-1)
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    );
  return titles.length === 0 ? null : `(?:${titles.join("|")})$`;
}

/**
 * A pull request's captures in light mode only: a change moving a dark pixel without the light one
 * is a colour token or theme module ({@link THEME}). Returns `{ lines }` without the dark
 * captures, or `{ dark }` saying why they stay: a theme path in the diff, or no diff (`changed` null).
 */
export function lightOnly(lines, changed) {
  if (changed === null) return { dark: "the diff could not be read" };
  const theme = changed.find((file) => THEME.test(file));
  if (theme) return { dark: `${theme} changes a colour token or theme` };
  return { lines: lines.filter((line) => !DARK.test(line)) };
}

/** Each spec owns its line numbers; never apply one file's spans to another. */
export function selectCaptureFiles({
  files,
  report,
  diff,
  graph,
  readSource,
  linesFor,
  visualSources = new Map(),
}) {
  // Route reach belongs to the diff: scoped to this selection so another call cannot reuse stale reach.
  const changed = diff.changed.filter((name) => !files.includes(name));
  const reach = changedRoutes(changed, graph, diff.context);
  const results = [];
  for (const file of files) {
    const source = readSource(file);
    const fileReport = {
      ...report,
      suites: report.suites.filter((suite) => path.basename(suite.file) === path.basename(file)),
    };
    const visualLines = linesFor(file);
    const result = selectCaptures({
      ...diff,
      // Another visual spec's edit is that file's own selection, never this one's.
      reach: { ...reach, visualSpec: reach.visualSpec || diff.changed.includes(file) },
      file,
      visualLines,
      graph,
      report: fileReport,
      source,
      visualSources,
      helpers: new Map([
        ...[...HELPER_MODULES, ...HARNESS_MODULES].flatMap((module) => [
          ...helperBodies(readSource(module)),
        ]),
        ...helperBodies(source),
      ]),
    });
    // Once every capture is required, later per-file walks cannot change the answer.
    if (result.mode === "all") return result;
    results.push(result);
  }
  return {
    mode: "affected",
    lines: new Set(results.flatMap((item) => [...item.lines])),
    why: new Map(results.flatMap((item) => [...item.why])),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const listFile = option(args, "list");
  const outFile = option(args, "out");
  if (!listFile || !outFile) {
    console.error(
      "usage: node scripts/visual-affected.mjs --list <json> --out <json> [--base <ref>] [--all] [--light-only] [--github-output] [--grep <file>]",
    );
    process.exit(2);
  }
  const report = JSON.parse(readFileSync(listFile, "utf8"));
  const every = listedTests(report);
  let result;
  // The diff's paths, or null when there is no diff to read (dark mode is then kept).
  /** @type {string[] | null} */
  let changedFiles = null;
  if (args.includes("--all")) {
    result = { mode: "all", why: "complete visual capture requested" };
  } else {
    const git = gitReader(ROOT);
    const base = option(args, "base") ?? "origin/main";
    const forkPoint = git(["merge-base", base, "HEAD"]);
    const diff = forkPoint ? diffContext({ git, forkPoint }) : null;
    if (diff === null) {
      result = { mode: "all", why: `git could not diff against ${base}` };
    } else {
      changedFiles = diff.changed;
      result = selectCaptureFiles({
        files: visualSpecs(ROOT),
        report,
        diff,
        graph: null,
        visualSources: await collectVisualSources(ROOT),
        readSource: (file) => readFileSync(path.join(ROOT, file), "utf8"),
        linesFor: (file) => changedLines(git(["diff", "--unified=0", forkPoint, "--", file]) ?? ""),
      });
    }
  }

  let durations = {};
  try {
    durations =
      JSON.parse(readFileSync(path.join(ROOT, "scripts/e2e-durations.json"), "utf8")).visual ?? {};
  } catch {}
  let chosen = result.mode === "all" ? every : every.filter((line) => result.lines.has(line));
  let mode = result.mode;
  let schemes = "";
  if (args.includes("--light-only")) {
    const light = lightOnly(chosen, changedFiles);
    if (light.dark) schemes = ` Dark mode too: ${light.dark}.`;
    else {
      chosen = light.lines;
      if (mode === "all") mode = "light";
      schemes = " Light mode only; the dark captures are the baseline's own (main captures both).";
    }
  }
  const filtered = mode === "all" ? report : filterReport(report, new Set(chosen));
  writeFileSync(
    outFile,
    JSON.stringify({ ...filtered, expectedCaptureTestIds: expectedCaptureTestIds(filtered) }),
  );
  const grepFile = option(args, "grep");
  if (grepFile) writeFileSync(grepFile, lightGrep(chosen) ?? "");
  const shards = mode === "all" ? FULL_SHARDS : shardCount(chosen, durations);

  const headline =
    mode === "all"
      ? `visual-affected: all ${every.length} captures on ${shards} shards — ${result.why}.${schemes}`
      : mode === "light"
        ? `visual-affected: ${chosen.length} of ${every.length} captures (every light-mode one) on ${shards} shard(s) — ${result.why}.${schemes}`
        : `visual-affected: ${chosen.length} of ${every.length} captures on ${shards} shard(s); the rest are copied from the baseline before the compare.${schemes}`;
  console.log(headline);
  if (mode === "affected") {
    for (const line of chosen) console.log(`  ${line}  — ${result.why.get(line)}`);
  }
  if (args.includes("--github-output") && process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      [
        `mode=${mode}`,
        `count=${shards}`,
        `shards=${JSON.stringify(Array.from({ length: shards }, (_, i) => i + 1))}`,
        `captured=${chosen.length}`,
        `total=${every.length}`,
        "",
      ].join("\n"),
    );
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${headline}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
