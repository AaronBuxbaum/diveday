import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

// No module under `src` sits in a static runtime import cycle, and loading `src/db/client.ts`, which opens, migrates and seeds the database, never evaluates the demo bootstrap's graph.
//
// @guard import-cycles
// @rule domain

const GUARD = "import-cycles";
export const SRC_ROOT = "src";
export const CLIENT = "src/db/client.ts";
export const BOOTSTRAP_MODULES = [
  "src/db/platform/dev-bootstrap.ts",
  "src/db/demo/demo-refresh.ts",
  "src/db/seed/index.ts",
  "src/db/money/stripe-accounts.ts",
  "src/db/money/stripe-providers.ts",
  "src/db/trips/trips.ts",
];
const CYCLE_FIX =
  "Move what the files share into a leaf module, or move the function to the module that owns it; inside a module's folder, import the sibling file and never its index. A dynamic `import()` hides the cycle and is not a fix.";
const BOOTSTRAP_FIX =
  "Move what both sides need into a leaf module (src/db/platform/query-helpers.ts), or load the far side with a dynamic `import()` after the database opens, as client.ts loads src/db/platform/dev-bootstrap.ts.";

function lineAt(source, index) {
  return source.slice(0, index).split("\n").length;
}

export function runtimeImports(source) {
  const imports = [];
  const staticForm = /(?:^|\n)\s*(?:import|export)\s+([^;]*?)\s+from\s+["']([^"']+)["']/g;
  for (const match of source.matchAll(staticForm)) {
    const clause = match[1].trim();
    if (clause.startsWith("type ")) continue;
    const braces = clause.match(/^\{([\s\S]*)\}$/);
    if (braces) {
      const names = braces[1]
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
      if (names.length > 0 && names.every((name) => name.startsWith("type "))) continue;
    }
    imports.push({
      specifier: match[2],
      line: lineAt(source, match.index + match[0].search(/\S/)),
    });
  }
  for (const match of source.matchAll(/(?:^|\n)\s*import\s+["']([^"']+)["']/g)) {
    imports.push({
      specifier: match[1],
      line: lineAt(source, match.index + match[0].search(/\S/)),
    });
  }
  return imports;
}

export function runtimeSpecifiers(source) {
  return runtimeImports(source).map((entry) => entry.specifier);
}

export function resolveSpecifier(from, specifier, has) {
  let base;
  if (specifier.startsWith("@/")) {
    base = path.posix.join(SRC_ROOT, specifier.slice("@/".length));
  } else if (specifier.startsWith(".")) {
    base = path.posix.join(path.posix.dirname(from), specifier);
  } else {
    return undefined;
  }
  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    path.posix.join(base, "index.ts"),
    path.posix.join(base, "index.tsx"),
  ]) {
    if (candidate.startsWith(`${SRC_ROOT}/`) && has(candidate)) return candidate;
  }
  return undefined;
}

export function buildGraph(sources) {
  const has = (file) => Object.hasOwn(sources, file);
  const graph = new Map();
  const lines = new Map();
  for (const [file, source] of Object.entries(sources)) {
    const edges = [];
    for (const { specifier, line } of runtimeImports(source)) {
      const target = resolveSpecifier(file, specifier, has);
      if (!target) continue;
      if (!edges.includes(target)) edges.push(target);
      if (!lines.has(`${file}>${target}`)) lines.set(`${file}>${target}`, line);
    }
    graph.set(file, edges);
  }
  return { graph, lines };
}

export function closureOf(graph, start) {
  const seen = new Set([start]);
  const queue = [start];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const target of graph.get(next) ?? []) {
      if (seen.has(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  }
  return seen;
}

function shortestPath(graph, from, to) {
  const parent = new Map([[from, undefined]]);
  const queue = [from];
  for (const node of queue) {
    if (node === to) {
      const hops = [];
      for (let hop = to; hop !== undefined; hop = parent.get(hop)) hops.unshift(hop);
      return hops;
    }
    for (const next of graph.get(node) ?? []) {
      if (parent.has(next)) continue;
      parent.set(next, node);
      queue.push(next);
    }
  }
  return undefined;
}

export function findCycleThrough(graph, start) {
  return (graph.get(start) ?? [])
    .map((next) => shortestPath(graph, next, start))
    .filter((hops) => hops !== undefined)
    .map((hops) => [start, ...hops])
    .toSorted((a, b) => a.length - b.length)[0];
}

export function cycleGroups(graph) {
  const order = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const groups = [];
  const visit = (node) => {
    order.set(node, order.size);
    low.set(node, order.get(node));
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!order.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node), low.get(next)));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node), order.get(next)));
      }
    }
    if (low.get(node) !== order.get(node)) return;
    const group = stack.splice(stack.indexOf(node));
    for (const member of group) onStack.delete(member);
    if (group.length > 1 || graph.get(node)?.includes(node)) groups.push(group.toSorted());
  };
  for (const node of graph.keys()) if (!order.has(node)) visit(node);
  return groups;
}

function cycleOf(graph, group, client) {
  if (group.includes(client)) return findCycleThrough(graph, client);
  return group
    .map((member) => findCycleThrough(graph, member))
    .toSorted((a, b) => a.length - b.length)[0];
}

function hopsWithLines(hops, lines) {
  return hops
    .map((file, index) =>
      index < hops.length - 1 ? `${file}:${lines.get(`${file}>${hops[index + 1]}`)}` : file,
    )
    .join(" -> ");
}

export function importCycleProblems(
  sources,
  { client = CLIENT, bootstrap = BOOTSTRAP_MODULES } = {},
) {
  if (!Object.hasOwn(sources, client)) return [`${client}: not found. Name where it moved.`];
  const { graph, lines } = buildGraph(sources);
  const problems = cycleGroups(graph).map((group) => {
    const cycle = cycleOf(graph, group, client);
    const size =
      group.length > cycle.length - 1 ? ` (${group.length} modules reach each other)` : "";
    return `${cycle[0]} is in an import cycle${size}: ${hopsWithLines(cycle, lines)}. ${CYCLE_FIX}`;
  });
  const closure = closureOf(graph, client);
  for (const module of bootstrap) {
    if (!Object.hasOwn(sources, module)) {
      problems.push(
        `${module}: listed in BOOTSTRAP_MODULES of scripts/check-import-cycles.mjs but not found. Name where it moved.`,
      );
      continue;
    }
    if (closure.has(module)) {
      problems.push(
        `${module} is evaluated by loading ${client}: ${hopsWithLines(shortestPath(graph, client, module), lines)}. ${BOOTSTRAP_FIX}`,
      );
    }
  }
  return problems;
}

function listSources(directory) {
  const out = [];
  for (const entry of readdirSync(directory)) {
    const full = path.posix.join(directory, entry);
    if (statSync(full).isDirectory()) out.push(...listSources(full));
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

export function readSources(root = SRC_ROOT) {
  const sources = {};
  for (const file of listSources(root)) sources[file] = readFileSync(file, "utf8");
  return sources;
}

function main() {
  const sources = readSources();
  const problems = importCycleProblems(sources);
  if (problems.length > 0) {
    console.error(`${GUARD}:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `${GUARD}: no import cycle across ${Object.keys(sources).length} modules, and ${CLIENT} evaluates none of the ${BOOTSTRAP_MODULES.length} bootstrap modules`,
  );
}

if (import.meta.main) main();
