import { importersOf, routeOf } from "./e2e-affected.mjs";
import { symbolReach } from "./symbol-reach.mjs";
import { HELPER_MODULES } from "./visual-capture-source.mjs";
import { isVisualSpec } from "./visual-specs.mjs";

/**
 * Paths no capture can move: docs, playbooks, infrastructure, unit tests, functional specs,
 * snapshots, migrations, the lockfile, and root files neither the build nor the browser reads. Not
 * `config/env-registry.mjs`: `next.config.ts` and `src/` import it.
 */
const INERT =
  /^(?:docs\/|\.claude\/|\.agents\/|infra\/|drizzle\/|extension\/|LICENSE$)|\.md$|\.snap$|(?:^|\/)[^/]+\.test\.(?:ts|tsx|mts|mjs|js)$|^e2e\/(?!visual(?:-[\w-]+)?\.spec\.ts$).+\.spec\.ts$|^(?:\.gitignore|\.gitattributes|\.env\.example|\.coderabbit\.yaml|\.mcp\.json|\.vercelignore|vercel\.json|biome\.json|cdk\.json|skills-lock\.json|pnpm-lock\.yaml|vitest\.config\.ts|drizzle\.config(?:\.prod)?\.ts|next-env\.d\.ts|tsconfig\.tsbuildinfo)$|\.d\.ts$/;

/** `scripts/` and `.github/` are inert except the files the capture or the build runs. */
const VISUAL_PLUMBING =
  /^scripts\/(?:visual-|symbol-reach|e2e-affected|e2e-shard|reg-suit-keys|wait-for-baseline|build-service-worker|check-e2e-build)|^\.github\/(?:workflows\/ci\.yml|actions\/)/;

/**
 * `src/` paths whose blast radius is every page: the data every capture shows. The orchestrator
 * `seed/index.ts` writes the demo shop's own row and its cast, which every page reads; the catalog
 * every agency and course card; the dev credentials every signed-in capture.
 */
const EVERYWHERE = /^src\/db\/(?:seed\/index\.ts|seed\/catalog\.ts|dev-credentials)/;

/** A seed scenario or the orchestrator: data, not a page. Its edit reaches the pages reading the tables it writes; nothing reaches a page *through* one (demo actions import the seed). */
const SEED = /^src\/db\/seed\/[\w-]+\.ts$/;

/** The schema: a table's edit reaches the modules that read that table, name by name. */
const SCHEMA = /^src\/db\/schema(?:\/|\.ts$)/;

/** Modules Next runs for every page without a page importing them. Not `instrumentation.ts`: it runs once at boot and registers providers by reference, which a name walk cannot tell from a call. */
const RUNTIME_ROOT = /^src\/proxy\.ts$|^src\/worker\//;

/**
 * A message bundle: `en-US/diver.json`, `en-US/content/<section>.json`,
 * `es-ES/staff/<namespace>.json`.
 */
const LOCALE = /^src\/i18n\/locales\/[^/]+\/(?:diver|(?:content|staff)\/[^/]+)\.json$/;

/** Dev dependencies that change what a page looks like when they move. */
const RENDERER =
  /^(?:next|react|react-dom|@next\/.+|@playwright\/test|playwright(?:-core)?|tailwindcss|@tailwindcss\/.+|postcss|lightningcss|babel-plugin-react-compiler|typescript)$/;

/** `package.json` scripts the e2e build or the capture runs. */
const BUILD_SCRIPT = /^(?:build|start|e2e|visual)/;

const CODE = /\.(?:ts|tsx|mts|mjs|js|jsx)$/;
const ENTRY = /\/(?:page|layout|route|template|loading|default|not-found|error)\.tsx?$/;

/** Why a `package.json` change can move pixels, or null when it cannot. */
export function packageJsonReach(before, after) {
  let a;
  let b;
  try {
    a = JSON.parse(before);
    b = JSON.parse(after);
  } catch {
    return "package.json could not be read on both sides";
  }
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (key === "scripts" || key === "devDependencies") continue;
    if (!same(a[key], b[key])) return `package.json changes ${key}`;
  }
  /** @type {[string, RegExp][]} */
  const partial = [
    ["devDependencies", RENDERER],
    ["scripts", BUILD_SCRIPT],
  ];
  for (const [field, matches] of partial) {
    const x = a[field] ?? {};
    const y = b[field] ?? {};
    for (const name of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (matches.test(name) && x[name] !== y[name]) return `package.json changes ${field}.${name}`;
    }
  }
  return null;
}

/** Every leaf of a JSON object, by dotted path. */
function leaves(value, prefix = "", out = new Map()) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      leaves(child, prefix ? `${prefix}.${key}` : key, out);
    }
  } else {
    out.set(prefix, JSON.stringify(value));
  }
  return out;
}

/** The message keys a bundle change adds, removes or rewords, as code names them, each with whether HEAD still has it. */
export function changedMessageKeys(file, before, after) {
  const namespace = file.match(/\/(?:content|staff)\/([^/]+)\.json$/)?.[1];
  const parse = (text) => (text === null ? {} : JSON.parse(text));
  const a = leaves(parse(before));
  const b = leaves(parse(after));
  const keys = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(key) === b.get(key)) continue;
    keys.push({ key: namespace ? `${namespace}.${key}` : key, removed: !b.has(key) });
  }
  return keys;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const QUOTE = "[\"'`]";

/** The source modules that may read message `key`: whole, without its leading segments (a scoped `t`), from a template on part of its path, or as a scope plus the rest. Over-reading only costs a capture. */
export function messageConsumers(key, sources) {
  const segments = key.split(".");
  const leaf = segments.at(-1);
  const joined = (from, to) => escapeRegExp(segments.slice(from, to).join("."));
  const patterns = [];
  for (let i = 0; i <= segments.length - Math.min(2, segments.length); i += 1) {
    patterns.push(new RegExp(`${QUOTE}${joined(i)}${QUOTE}`));
  }
  for (let end = segments.length - 1; end >= 1; end -= 1) {
    for (let start = 0; start < end; start += 1) {
      patterns.push(new RegExp(`${QUOTE}${joined(start, end)}\\.\\$\\{`));
    }
  }
  const scopes = [];
  for (let i = 1; i < segments.length; i += 1) {
    scopes.push([
      new RegExp(`${QUOTE}${joined(0, i)}${QUOTE}`),
      new RegExp(`${QUOTE}${joined(i)}${QUOTE}`),
    ]);
  }
  const hits = new Map();
  for (const [file, text] of sources) {
    if (
      !text.includes(leaf) &&
      !segments.slice(0, -1).some((segment) => text.includes(`${segment}.\${`))
    ) {
      continue;
    }
    // A bare leaf is common in unrelated modules. Only scan lines with patterns that
    // actually match this file; a match on a line must also match the complete text.
    const tests = patterns.filter((pattern) => pattern.test(text));
    // A scope (`useTranslations("shopHome.spine")`) and the rest of the key in one module.
    for (const [scope, rest] of scopes) {
      if (scope.test(text) && rest.test(text)) tests.push(scope, rest);
    }
    if (tests.length === 0) continue;
    const lines = linesWhere(text, (line) => tests.some((pattern) => pattern.test(line)));
    if (lines.size > 0) hits.set(file, lines);
  }
  return hits;
}

/** The source files that name a `public/` asset: by its path, or, when nothing does, by its folder (a slug-built path). A JSON file that names it stands in for its importers. */
export function assetConsumers(file, sources) {
  const served = file.slice("public".length);
  const encoded = encodeURI(served);
  const folder = served.slice(0, served.lastIndexOf("/") + 1);
  let found = namedBy([served, encoded], sources, { code: false });
  if (found.size === 0 && folder.length > 1) found = namedBy([folder], sources, { code: false });
  const out = new Map();
  for (const [consumer, lines] of found) {
    if (!consumer.endsWith(".json")) {
      out.set(consumer, lines);
      continue;
    }
    const name = consumer.split("/").pop();
    for (const [importer, at] of namedBy([`/${name}"`, `/${name}'`], sources)) {
      out.set(importer, at);
    }
  }
  return out;
}

/** The line numbers (1-based) of `text` that `test` accepts. */
function linesWhere(text, test) {
  const lines = new Set();
  text.split("\n").forEach((line, i) => {
    if (test(line)) lines.add(i + 1);
  });
  return lines;
}

/**
 * The files in `sources` (code only, unless `code` is false) that name one of `needles`, each
 * with the lines that do.
 */
function namedBy(needles, sources, { code = true } = {}) {
  const found = new Map();
  for (const [file, text] of sources) {
    if (code && !CODE.test(file)) continue;
    if (!needles.some((needle) => text.includes(needle))) continue;
    found.set(
      file,
      linesWhere(text, (line) => needles.some((needle) => line.includes(needle))),
    );
  }
  return found;
}

const ALL_LINES = "all";

/** Where `name`, exported by `file`, is declared: through re-exports and `export *` barrels. */
function declarationOf(index, file, name, seen = new Set()) {
  if (seen.has(file)) return null;
  seen.add(file);
  const parsed = index.get(file);
  if (!parsed) return null;
  const item = parsed.items.find((it) => it.exports.includes(name));
  if (item) return { file, line: item.start };
  for (const reexport of parsed.reexports) {
    if (reexport.exported === name) return declarationOf(index, reexport.target, reexport.imported);
  }
  for (const target of parsed.stars) {
    const found = declarationOf(index, target, name, seen);
    if (found) return found;
  }
  return null;
}

/** `items` and every item of the same module declaring a name they use, to a fixpoint. */
function withLocalCallees(parsed, items) {
  const out = new Set(items);
  let grew = true;
  while (grew) {
    grew = false;
    for (const item of parsed.items) {
      if (out.has(item) || item.kind !== "declaration") continue;
      if (![...out].some((used) => item.locals.some(({ local }) => used.names.has(local))))
        continue;
      out.add(item);
      grew = true;
    }
  }
  return out;
}

/** A drizzle write, `db.insert(bookings)` / `tx.update(people)` / `.delete(x)`: the table's name. */
const WRITE = /\.(?:insert|update|delete)\(\s*([\w$]+)\s*[,)]/g;

/** The schema tables `items` of `parsed` write, as `{ target, imported }` bindings: their writes, their local helpers', and one hop into an imported `src/db/` writer. A table only read is not changed data. */
function tablesWritten(index, parsed, items, hop = true) {
  const used = withLocalCallees(parsed, items);
  const written = new Set();
  for (const item of used) for (const [, name] of item.text.matchAll(WRITE)) written.add(name);
  const out = [];
  for (const { local, target, imported } of parsed.imports) {
    if (!target) continue;
    if (SCHEMA.test(target)) {
      if (written.has(local)) out.push({ target, imported });
      continue;
    }
    if (!hop || !/^src\/db\//.test(target) || SEED.test(target)) continue;
    if (![...used].some((item) => item.names.has(local))) continue;
    const writer = index.get(target);
    const declared = writer?.items.filter((it) => it.exports.includes(imported)) ?? [];
    if (declared.length > 0) out.push(...tablesWritten(index, writer, declared, false));
  }
  return out;
}

/**
 * The module index with no edge out of a seed module: the walk stops at the data.
 * @param {(from: string) => boolean} [keep]
 */
function sealed(modules, keep = () => false) {
  const importers = new Map();
  for (const [file, from] of modules.importers) {
    importers.set(file, SEED.test(file) ? new Set([...from].filter(keep)) : from);
  }
  return { ...modules, importers };
}

/**
 * The modules a diff reaches when some of it is data: three walks over the module index, none
 * passing *through* a seed module.
 *
 *   1. code: `edited`, name by name. A seed scenario reached is data, handed to walk 2; the
 *      orchestrator or dev credentials is every capture (`{ all }`).
 *   2. data: the scenarios `data` names and walk 1 reached, followed into the scenarios importing
 *      them; the tables their touched items write (`tablesWritten`) are what the edit changes.
 *   3. schema: `schema`'s changed lines and walk 2's tables, name by name to their readers.
 *
 * Returns `{ reached }` (every module touched outside the seed) or `{ all }`.
 */
export function dataReach(
  modules,
  { edited = new Map(), data = new Map(), schema = new Map(), before },
) {
  const { index } = modules;
  const outside = sealed(modules);
  const reached = new Set();
  const scenarios = new Map(data);
  for (const [file, exports] of symbolReach(outside, edited, { before })) {
    if (!SEED.test(file)) {
      if (EVERYWHERE.test(file)) {
        return { all: `the diff reaches ${file}, which builds the data every capture shows` };
      }
      reached.add(file);
      continue;
    }
    if (EVERYWHERE.test(file) && file === "src/db/seed/index.ts") {
      return { all: `the diff reaches ${file}, which builds the data every capture shows` };
    }
    if (scenarios.has(file)) continue;
    const parsed = index.get(file);
    const at =
      exports === ALL_LINES
        ? ALL_LINES
        : parsed.items.filter((it) => it.exports.some((name) => exports.has(name)));
    if (at === ALL_LINES || at.length > 0) {
      scenarios.set(file, at === ALL_LINES ? at : at.map((it) => it.start));
    }
  }
  // Scenario to scenario only: the orchestrator imports every one and writes nothing of theirs.
  const amongSeeds = sealed(modules, (from) => SEED.test(from) && from !== "src/db/seed/index.ts");
  const tables = new Map(schema);
  const touched = symbolReach(amongSeeds, scenarios, { before });
  for (const [file, exports] of touched) {
    const parsed = index.get(file);
    const lines = scenarios.get(file);
    let items;
    if (lines === ALL_LINES || exports === ALL_LINES) items = parsed.items;
    else {
      items = parsed.items.filter(
        (it) =>
          it.kind === "declaration" &&
          (it.exports.some((name) => exports.has(name)) ||
            [...(lines ?? [])].some((line) => line >= it.start && line <= it.end) ||
            parsed.imports.some(({ local, target, imported }) => {
              const theirs = touched.get(target);
              if (!theirs || !it.names.has(local)) return false;
              return theirs === ALL_LINES || theirs.has(imported);
            })),
      );
    }
    for (const { target, imported } of tablesWritten(index, parsed, items)) {
      const declared = declarationOf(index, target, imported);
      if (!declared) return { all: `${file} writes ${imported}, which no schema module declares` };
      const prior = tables.get(declared.file);
      if (prior === ALL_LINES) continue;
      tables.set(declared.file, new Set([...(prior ?? []), declared.line]));
    }
  }
  // Not the proxy either: the route's own page reads the same table, so the walk has reached it.
  for (const file of symbolReach(outside, tables, { before }).keys()) {
    if (!SEED.test(file) && !RUNTIME_ROOT.test(file)) reached.add(file);
  }
  return { reached };
}

/**
 * Why `changed` cannot be bounded (a reason to capture everything), or the routes it reaches:
 * `{ all: string }` or `{ routes: [{ route, broad }], boundaries, visualSpec, helpersEdited }`:
 * `boundaries` are the not-found and error pages edited (`{ route, boundary }`); `visualSpec`
 * says {@link editedCaptures} must read the visual spec's changed lines, and `helpersEdited` names the
 * helper modules whose changed lines must be read.
 *
 * `context` reads what a path alone cannot say; a piece left out falls back to capturing everything:
 *   - `before(file)` / `after(file)`: the file's text at the fork point / at HEAD, null when absent;
 *   - `sources`: `src/` text by path, to find who names a message key or an asset;
 *   - `configImports`: the `src/` modules `next.config.ts` imports;
 *   - `lines` (each changed `src/` file's changed lines) and `modules` (the `symbol-reach.mjs`
 *     index) follow an edit name by name; without them a module reaches every importing page.
 */
export function changedRoutes(changed, graph, context = {}) {
  const { before, after, sources, configImports = [], lines, modules } = context;
  const hasModule = (file) => (modules ? modules.index.has(file) : graph.has(file));
  const routes = new Map();
  const add = (route) => {
    const key = route.route;
    const prior = routes.get(key);
    routes.set(key, { route: key, broad: Boolean(prior?.broad || route.broad) });
  };
  // Modules the diff changes, each with its changed lines or "all".
  const edited = new Map();
  const seed = (file, at) => {
    const prior = edited.get(file);
    if (prior === "all" || at === "all") edited.set(file, "all");
    else edited.set(file, new Set([...(prior ?? []), ...at]));
  };
  const seedAll = (found) => {
    for (const [file, at] of found) seed(file, at);
  };
  // Seed scenarios and schema modules the diff changes: data, followed to its readers below.
  const data = new Map();
  const schema = new Map();
  // Locale bundles share message keys and read the same source snapshot.
  const tracedKeys = new Set();
  let visualSpec = false;
  const helpersEdited = [];
  const boundaries = [];
  // A layout or loading state draws every page beneath it; a not-found or error page draws only
  // the captures that hit it.
  const addEntry = (file) => {
    const route = routeOf(file);
    if (!route) return;
    const boundary = file.match(/\/(not-found|error)\.tsx?$/)?.[1];
    if (boundary) boundaries.push({ route: route.route, boundary });
    else add(route);
  };
  for (const file of changed) {
    if (INERT.test(file)) continue;
    if (isVisualSpec(file)) {
      visualSpec = true;
      continue;
    }
    if (file.startsWith("scripts/") || file.startsWith(".github/")) {
      if (VISUAL_PLUMBING.test(file)) return { all: `${file} is the capture's own plumbing` };
      continue;
    }
    if (HELPER_MODULES.includes(file)) {
      helpersEdited.push(file);
      continue;
    }
    if (file.startsWith("e2e/")) return { all: `${file} is the capture harness` };
    if (file.startsWith("config/") && CODE.test(file)) {
      if (!sources) return { all: `${file} was not traced to its importers` };
      seedAll(namedBy([file.replace(/\.[^.]+$/, "")], sources));
      continue;
    }
    if (file === "package.json") {
      if (!before || !after) return { all: "package.json was not read" };
      const why = packageJsonReach(before(file), after(file));
      if (why) return { all: why };
      continue;
    }
    if (file.startsWith("public/")) {
      if (!sources) return { all: `${file} was not traced to its consumers` };
      const consumers = assetConsumers(file, sources);
      const css = [...consumers.keys()].find((consumer) => !CODE.test(consumer));
      if (css) return { all: `${file} is named by ${css}, which no import can follow` };
      seedAll(consumers);
      continue;
    }
    if (LOCALE.test(file)) {
      if (!sources || !before || !after) return { all: `${file} was not traced to its keys` };
      let keys;
      try {
        keys = changedMessageKeys(file, before(file), after(file));
      } catch {
        return { all: `${file} could not be parsed` };
      }
      for (const { key, removed } of keys) {
        if (removed || tracedKeys.has(key)) continue;
        tracedKeys.add(key);
        // A key no module names is not on any screen (`check:copy` reports it as unused).
        for (const [consumer, at] of messageConsumers(key, sources)) {
          if (CODE.test(consumer)) seed(consumer, at);
        }
      }
      continue;
    }
    if (!file.startsWith("src/")) return { all: `${file} can reach every page` };
    if (EVERYWHERE.test(file)) return { all: `${file} is data every capture shows` };
    if (SEED.test(file) || SCHEMA.test(file)) {
      if (!modules?.index.has(file)) {
        // Deleted: what read or ran it is in the same diff.
        if (modules && after && after(file) === null) continue;
        return { all: `${file} is data the import graph does not hold` };
      }
      (SEED.test(file) ? data : schema).set(file, lines?.get(file) ?? "all");
      continue;
    }
    if (file.endsWith(".json") && sources) {
      // Data a module imports (`src/content/*.json`): its importers carry the reach.
      seedAll(namedBy([`/${file.split("/").pop()}`], sources));
      continue;
    }
    if (!CODE.test(file)) return { all: `${file} is not code an import can be followed through` };
    if (file.startsWith("src/app/")) {
      addEntry(file);
      // A route's own component can be imported by another route's page too.
      if (modules && hasModule(file)) seed(file, lines?.get(file) ?? "all");
      continue;
    }
    if (!hasModule(file)) {
      // Deleted: every module that imported it is in the same diff, and carries the reach.
      if (after && after(file) === null) continue;
      return { all: `${file} is not in the import graph` };
    }
    seed(file, lines?.get(file) ?? "all");
  }
  // The modules the edits reach: name by name when the module index is given, else file by file.
  const reached = new Set();
  if (modules) {
    const reach = dataReach(modules, { edited, data, schema, before });
    if (reach.all !== undefined) return { all: reach.all };
    for (const file of reach.reached) reached.add(file);
  } else {
    for (const file of edited.keys()) {
      if (graph.has(file)) for (const importer of importersOf(graph, [file])) reached.add(importer);
    }
    // An edit the seed runs (a write helper it calls) changes the data every capture shows.
    const seeded = [...reached].find((f) => EVERYWHERE.test(f) || SEED.test(f));
    if (seeded) {
      return { all: `the diff reaches ${seeded}, which builds the data every capture shows` };
    }
  }
  const root = [...reached].find((f) => RUNTIME_ROOT.test(f) || configImports.includes(f));
  if (root) return { all: `the diff reaches ${root}, which runs for every page` };
  // A module no page reaches (a test fixture, a script's helper) moves no capture.
  for (const entry of [...reached].filter((f) => ENTRY.test(f))) addEntry(entry);
  return { routes: [...routes.values()], boundaries, visualSpec, helpersEdited };
}
