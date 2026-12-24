// What a visual spec's own source says of each capture: its lines, its helpers and the paths it names.
import path from "node:path";
import { testListLine } from "./e2e-shard.mjs";

/** Helper modules every spec shares: an edit to one is traced helper by helper to the captures that call it. */
export const HELPER_MODULES = [
  "e2e/helpers.ts",
  "e2e/trip-page-helpers.ts",
  "e2e/deck-helpers.ts",
  "e2e/waiver-helpers.ts",
  "e2e/course-session-helpers.ts",
];

/** The capture harness's own modules: an edit to one recaptures everything, and a capture's paths may be named in one. */
export const HARNESS_MODULES = [
  "e2e/visual-harness.ts",
  "e2e/visual-scenes.ts",
  "e2e/visual-offline-record.ts",
  "e2e/visual-settle.ts",
  "e2e/visual-renderer.ts",
];

/** A route or a literal path, as segments; a `[param]` or `${…}` segment matches anything. */
function segmentsOf(route) {
  return route
    .split("/")
    .filter(Boolean)
    .map((segment) => (/^\[.*\]$|\$\{/.test(segment) ? null : segment));
}

/** `prefix` names `route` or an ancestor of it, segment by segment. */
export function covers(prefix, route) {
  const a = segmentsOf(prefix);
  const b = segmentsOf(route);
  if (a.length > b.length) return false;
  return a.every((segment, i) => segment === null || b[i] === null || segment === b[i]);
}

/** Every app path a source text names in a string literal. */
export function literalPaths(text) {
  const paths = new Set();
  const SEGMENT = String.raw`(?:[\w.~%[\]-]+|\$\{[^}]+\})`;
  const pattern = new RegExp(
    String.raw`["'\`](\/${SEGMENT}(?:\/${SEGMENT})*\/?|\/)(?=["'\`?#])`,
    "g",
  );
  for (const match of text.matchAll(pattern)) {
    const found = match[1];
    if (/^\/(?:_next|api\/test)\b/.test(found)) continue;
    // A bare "/" is usually `split("/")` and as a path would cover every route; it counts only as a navigation's argument.
    if (
      found === "/" &&
      !/\.goto\(\s*$/.test(text.slice(Math.max(0, match.index - 12), match.index))
    ) {
      continue;
    }
    paths.add(found.replace(/\/$/, "") || "/");
  }
  return paths;
}

/** Top-level declarations in a module, with the lines they span (1-based): a function's body, or a constant's statement (a path is often a constant). */
export function helperSpans(source) {
  const lines = source.split("\n");
  const spans = [];
  const FUNCTION = /^(\s*)(?:export\s+)?(?:async\s+)?function\s+(\w+)\b/;
  // A constant at the top level, or a function-valued one at any depth (a describe block's own
  // `const openWalkIn = async (page) => {`).
  const CONSTANT = /^(\s*)(?:export\s+)?(?:const|let)\s+(\w+)\b(.*)$/;
  for (let i = 0; i < lines.length; i += 1) {
    const fn = lines[i].match(FUNCTION);
    const constant = fn ? null : lines[i].match(CONSTANT);
    const match = fn ?? constant;
    if (!match) continue;
    const indent = match[1];
    if (constant && indent !== "" && !/=\s*(?:async\s*)?(?:\(|\w+\s*=>)/.test(constant[3]))
      continue;
    const block = Boolean(fn) || /[{([]\s*$/.test(lines[i]);
    const closes = new RegExp(`^${indent}[})\\]]`);
    let end = i;
    if (block || !/;\s*$/.test(lines[i])) {
      // A block runs to its closing bracket at its own indent; a statement to its semicolon.
      while (
        end < lines.length - 1 &&
        !(block ? end > i && closes.test(lines[end]) : /;\s*$/.test(lines[end]))
      ) {
        end += 1;
      }
    }
    spans.push({
      name: match[2],
      start: i + 1,
      end: end + 1,
      body: lines.slice(i, end + 1).join("\n"),
    });
  }
  return spans;
}

/** {@link helperSpans} by name, a name declared twice keeping both bodies. */
export function helperBodies(source) {
  const bodies = new Map();
  for (const { name, body } of helperSpans(source)) {
    bodies.set(name, bodies.has(name) ? `${bodies.get(name)}\n${body}` : body);
  }
  return bodies;
}

/** The text a capture reads: its own lines and the helpers and constants it names, transitively. */
export function captureText(block, helpers) {
  const seen = new Set();
  const parts = [block];
  const queue = [block];
  while (queue.length > 0) {
    const text = queue.pop();
    for (const match of text.matchAll(/\b([A-Za-z_]\w*)\b/g)) {
      const name = match[1];
      if (seen.has(name) || !helpers.has(name)) continue;
      seen.add(name);
      parts.push(helpers.get(name));
      queue.push(helpers.get(name));
    }
  }
  return { text: parts.join("\n"), names: seen };
}

/** The new-side line numbers a `git diff -U0` touches in one file; a pure deletion marks both neighbours. */
export function changedLines(diffText) {
  const lines = new Set();
  for (const match of diffText.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    if (count === 0) {
      lines.add(start);
      lines.add(start + 1);
    }
    for (let line = start; line < start + count; line += 1) lines.add(line);
  }
  return lines;
}

/** Every listed capture with its `--test-list` line and the source lines it spans (to the next listed test's). Two captures made in one loop share a line and so a span. */
export function captureSpans(report, sourceLines, visualSources = new Map()) {
  const tests = [];
  function walk(suite, titles, file) {
    for (const spec of suite.specs ?? []) {
      tests.push({
        line: testListLine(spec.file ?? file, [...titles, spec.title]),
        at: spec.line,
        file: path.basename(spec.file ?? file),
        rootFile: path.basename(file),
      });
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title], file);
  }
  for (const suite of report?.suites ?? []) walk({ ...suite, specs: suite.specs }, [], suite.file);
  return tests.map((test) => {
    const lines =
      visualSources.get(test.file)?.split("\n") ??
      (test.file === test.rootFile ? sourceLines : undefined);
    if (!lines) return { ...test, text: "", sourceMissing: true };
    const starts = [
      ...new Set(tests.filter((other) => other.file === test.file).map((other) => other.at)),
    ].sort((a, b) => a - b);
    const next = starts.find((start) => start > test.at) ?? lines.length + 1;
    return { ...test, text: lines.slice(test.at - 1, next - 1).join("\n") };
  });
}

/**
 * What an edit to the visual spec `file` recaptures: the captures whose test body holds a changed
 * line, and those that call (transitively) a helper whose lines changed. A changed line in
 * neither (an import, a `beforeEach`, a describe's options) can move any capture: `{ all }`.
 */
export function editedCaptures(spans, source, changed, file = "the visual spec") {
  const sourceLines = source.split("\n");
  const helpers = helperSpans(source);
  const touched = new Set();
  const bodies = [...new Set(spans.map((span) => span.at))].map((at) => {
    const indent = sourceLines[at - 1]?.match(/^\s*/)[0] ?? "";
    let end = at;
    const closes = new RegExp(`^${indent}\\}\\);?\\s*$`);
    while (end < sourceLines.length && !closes.test(sourceLines[end])) {
      end += 1;
    }
    return { at, end: end + 1 };
  });
  const hitAt = new Set();
  for (const line of changed) {
    if (line > sourceLines.length) continue;
    const body = bodies.find((b) => line >= b.at && line <= b.end);
    if (body) {
      hitAt.add(body.at);
      continue;
    }
    const helper = helpers.find((h) => line >= h.start && line <= h.end);
    if (helper) {
      touched.add(helper.name);
      continue;
    }
    if (/^\s*(?:\/\/.*)?$/.test(sourceLines[line - 1] ?? "")) continue;
    return { all: `${file} line ${line} sits outside every capture and helper` };
  }
  return { at: hitAt, helpers: touched };
}

/**
 * The helpers an edit to a helper module touches, by name, or `{ all }` when a changed line sits
 * outside every helper (an import, a module-level statement).
 */
export function editedHelpers(source, changed, file) {
  const sourceLines = source.split("\n");
  const helpers = helperSpans(source);
  const touched = new Set();
  for (const line of changed) {
    if (line > sourceLines.length) continue;
    const helper = helpers.find((h) => line >= h.start && line <= h.end);
    if (helper) touched.add(helper.name);
    else if (!/^\s*(?:\/\/.*|\*.*|\/\*.*)?$/.test(sourceLines[line - 1] ?? "")) {
      return { all: `${file} line ${line} sits outside every helper` };
    }
  }
  return { helpers: touched };
}
