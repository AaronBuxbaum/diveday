import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { loadMessages } from "./check-raw-messages.mjs";
import { sourceFiles, withoutComments } from "./source-tree.mjs";

/**
 * **Client copy has a provider above it.** Every Client Component that calls
 * `useTranslations` must sit under a `DiverIntlProvider` (or the
 * `ErrorBoundaryIntlProvider`) carrying the words it reads, or a diver reads the
 * key instead. Outside production the provider throws on a word it does not carry
 * (`src/i18n/DiverCopyBoundary.tsx`); this reads every route, rendered by a test or not.
 *
 * It follows the import graph from each consumer back to every route that renders it, and counts
 * a provider only on a path that renders the consumer inside it. A key handed over as a prop is
 * the render's to catch.
 *
 * Staff copy is held one key at a time (ADR 20260811-staff-copy-provider).
 *
 * @guard intl-providers
 * @rule i18n
 */

/** The segment files that wrap what they do not name. */
const WRAPPING_FILES = ["layout.tsx", "template.tsx"];
const SEGMENT_FILES = [...WRAPPING_FILES, "page.tsx", "error.tsx"];

/**
 * The bearer-token routes and the public shop namespace whose `error.tsx` reads
 * `errorBoundary` copy, and the staff shell's two (ADR 20260803-error-boundary-copy-bridge).
 */
export const ERROR_BOUNDARIES_WITH_COPY = [
  "(token)/error.tsx",
  "(token)/recap/[token]/error.tsx",
  "(token)/waivers/[token]/error.tsx",
  "s/[shopSlug]/error.tsx",
  "shop/[shopSlug]/error.tsx",
  "shop/[shopSlug]/trips/[id]/error.tsx",
];

/**
 * The namespaces a provider in this source offers, or null when it mounts
 * none. `DiverIntlProvider` names them in a prop (inline, or a module-scope
 * `const NAME = [...]`); `ErrorBoundaryIntlProvider` carries exactly
 * `errorBoundary`, by construction.
 */
export function providedNamespaces(source) {
  const offered = new Set();
  if (source.includes("<ErrorBoundaryIntlProvider")) offered.add("errorBoundary");
  if (!source.includes("<DiverIntlProvider")) return offered.size > 0 ? offered : null;
  // `DiverIntlProvider` always carries the words bundle (src/i18n/DiverIntlProvider.tsx).
  offered.add("words");
  for (const block of source.matchAll(/namespaces=\{\[([^\]]*)\]\}/g)) {
    for (const name of block[1].matchAll(/"([^"]+)"/g)) offered.add(name[1]);
  }
  for (const prop of source.matchAll(/namespaces=\{([A-Z_][A-Z0-9_]*)\}/g)) {
    const list = source.match(new RegExp(`const ${prop[1]} = \\[([^\\]]*)\\]`));
    for (const name of list?.[1].matchAll(/"([^"]+)"/g) ?? []) offered.add(name[1]);
  }
  return offered;
}

/** What a Client Component reads: the namespace a hook names, and every whole key spelled out. */
export function requiredNamespaces(source, keys = new Set()) {
  const needed = new Set();
  for (const call of source.matchAll(/use(?:Boundary)?Translations\(\s*"([^"]+)"\s*\)/g))
    needed.add(call[1]);
  for (const key of spelledKeys(source, keys)) needed.add(key);
  return needed;
}

export function providedStaffPaths(source) {
  const lists = [...source.matchAll(/<StaffIntlProvider\b[^<]*?\bnamespaces=\{([^}]*)\}/g)];
  if (lists.length === 0) return null;
  const offered = new Set();
  for (const [, list] of lists) {
    const named = /^\s*[A-Z_][A-Z0-9_]*\s*$/.test(list)
      ? (source.match(new RegExp(`const ${list.trim()} = \\[([^\\]]*)\\]`))?.[1] ?? "")
      : list;
    for (const name of named.matchAll(/"([^"]+)"/g)) offered.add(name[1]);
  }
  return offered;
}

/** Whole keys; one assembled at runtime needs the section it is assembled under. */
export function spelledKeys(source, keys) {
  const needed = new Set();
  for (const literal of source.matchAll(/["']([A-Za-z]\w*(?:\.\w+)+)["']/g))
    if (keys.has(literal[1])) needed.add(literal[1]);
  for (const template of source.matchAll(/`([A-Za-z]\w*(?:\.\w+)*)\.\w*\$\{/g))
    if ([...keys].some((key) => key.startsWith(`${template[1]}.`))) needed.add(template[1]);
  return needed;
}

const underAny = (offered) => (path) =>
  [...offered].some((section) => path === section || path.startsWith(`${section}.`));

const diverCopy = (root, sources, keys) => ({
  tags: "DiverIntlProvider|ErrorBoundaryIntlProvider",
  provided: providedNamespaces,
  required: (file, source) =>
    requiredNamespaces(withImportedCopy(root, file, source, sources), keys),
  hook: "useTranslations",
  provider: "diver copy provider",
});
const staffCopy = (keys, source, helpers) => ({
  tags: "StaffIntlProvider",
  provided: providedStaffPaths,
  required: () => spelledKeys(`${source}\n${helpers}`, keys),
  hook: "useStaffTranslations",
  provider: "StaffIntlProvider",
  everyUseReachesAPage: true,
});

function offeredAbove(app, file, sources, copy) {
  for (let directory = path.dirname(file); ; directory = path.dirname(directory)) {
    for (const name of WRAPPING_FILES) {
      const offered = copy.provided(sources.get(path.join(directory, name)) ?? "");
      if (offered) return offered;
    }
    if (directory === app || directory === path.dirname(directory)) return null;
  }
}

function resolveImport(root, importer, specifier, sources) {
  const isAlias = specifier.startsWith("@/");
  if (!isAlias && !specifier.startsWith(".")) return null;
  const base = isAlias
    ? path.join(root, "src", specifier.slice(2))
    : path.resolve(path.dirname(importer), specifier);
  const indexes = [path.join(base, "index.ts"), path.join(base, "index.tsx")];
  for (const candidate of [base, `${base}.tsx`, `${base}.ts`, ...indexes]) {
    if (sources.has(candidate)) return candidate;
  }
  return null;
}

/** What a file imports by value: the module, and each name there and here. */
function valueImports(source) {
  return [...source.matchAll(/\bimport\s+([^;]*?)\s+from\s+["']([^"']+)["']/g)]
    .filter(([, clause]) => !/^type\b/.test(clause))
    .map(([, clause, specifier]) => ({
      specifier,
      bindings: clause
        .replace(/[{}]/g, "")
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name && !/^type\s/.test(name))
        .map((name) => {
          const parts = name.split(/\s+as\s+/);
          return { imported: parts[0].trim(), local: parts.at(-1).trim() };
        }),
    }))
    .filter(({ bindings }) => bindings.length > 0);
}

/** Value-import edges, including the local component names rendered by a wrapper. */
function importerGraph(root, sources) {
  const graph = new Map();
  for (const [file, source] of sources) {
    for (const { specifier, bindings } of valueImports(source)) {
      const target = resolveImport(root, file, specifier, sources);
      if (!target) continue;
      const edges = graph.get(target) ?? [];
      edges.push({ importer: file, bindings });
      graph.set(target, edges);
    }
  }
  return graph;
}

const mentions = (source, name) => new RegExp(`\\b${name}\\b`).test(source);

/**
 * The top-level declarations an import reaches: the named ones, and whatever in the file they use.
 * The cancelled notice does not render the booking form merely because both share a file. A name
 * this cannot find (a default import, a re-export) reaches the whole source.
 */
function importedSource(source, bindings) {
  const declared = new Map();
  for (const piece of source.split(
    /^(?=(?:export|import|async|function|const|let|class|type|interface)\b)/m,
  )) {
    const name = piece.match(
      /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|const|let|class)\s+(\w+)/,
    )?.[1];
    if (name) declared.set(name, piece);
  }
  const reached = new Set(bindings.map((binding) => binding.imported));
  if (![...reached].every((name) => declared.has(name))) return source;
  for (const name of reached)
    for (const other of declared.keys())
      if (!reached.has(other) && mentions(declared.get(name), other)) reached.add(other);
  return [...reached].map((name) => declared.get(name)).join("\n");
}

/** `source` with the tables and helpers it uses from other modules, which may hold its keys. */
function withImportedCopy(root, file, source, sources, seen = new Set()) {
  let text = source;
  for (const { specifier, bindings } of valueImports(sources.get(file))) {
    const target = resolveImport(root, file, specifier, sources);
    if (!target || /^\s*["']use server["']/.test(sources.get(target))) continue;
    for (const binding of bindings) {
      const id = `${target}#${binding.imported}`;
      if (seen.has(id) || !mentions(source, binding.local)) continue;
      seen.add(id);
      const reached = importedSource(sources.get(target), [binding]);
      if (isDiverConsumer(reached)) continue;
      text += `\n${withImportedCopy(root, target, reached, sources, seen)}`;
    }
  }
  return text;
}

const providerBlocks = (copy) => new RegExp(`<(${copy.tags})\\b[\\s\\S]*?<\\/\\1\\s*>`, "g");

const isClientFile = (source) => /^\s*["']use client["']/.test(source);

/** A server wrapper supplies copy only to imported components inside its provider. */
function renderedProvider(source, names, copy) {
  if (isClientFile(source)) return null;
  const offered = new Set();
  let sawProvider = false;
  // Keep module-scope namespace lists available without borrowing another
  // provider's inline list in the same component.
  const constants = [...source.matchAll(/const\s+[A-Z_][A-Z0-9_]*\s*=\s*\[[^\]]*\]/g)].join("\n");
  for (const [block] of source.matchAll(providerBlocks(copy))) {
    if (!names.some((name) => new RegExp(`<${name.replace(/\*/g, "")}\\b`).test(block))) continue;
    for (const namespace of copy.provided(`${constants}\n${block}`) ?? []) offered.add(namespace);
    sawProvider = true;
  }
  return sawProvider ? offered : null;
}

/** A rendered server shell can put its own provider around the route's children. */
function renderedShellProvider(file, sources, graph, copy) {
  const source = sources.get(file) ?? "";
  for (const [target, edges] of graph) {
    for (const { importer, bindings } of edges) {
      if (importer !== file) continue;
      const shell = sources.get(target) ?? "";
      const wraps = bindings.some(({ local }) =>
        new RegExp(`<${local}\\b[\\s\\S]*?<\\/${local}\\s*>`).test(source),
      );
      if (!wraps || isClientFile(shell)) continue;
      for (const [block] of importedSource(shell, bindings).matchAll(providerBlocks(copy))) {
        const offered = /\{\s*children\s*\}/.test(block) && copy.provided(block);
        if (offered) return offered;
      }
    }
  }
  return null;
}

/**
 * Every import route is checked separately, so a wrapped route cannot bless a bypass. The nearest
 * provider is the only one heard: a nested one replaces the words above it.
 */
function compositionOffers(app, consumer, sources, graph, copy) {
  const results = [];
  const walk = (file, inner, seen, throughNames, needed) => {
    const offered = inner ?? renderedShellProvider(file, sources, graph, copy);
    const isSegment =
      file.startsWith(app + path.sep) && SEGMENT_FILES.includes(path.basename(file));
    const parents = graph.get(file) ?? [];
    if (isSegment || parents.length === 0) {
      results.push({ offered: offered ?? offeredAbove(app, file, sources, copy), file, needed });
      return;
    }
    for (const { importer, bindings } of parents) {
      if (seen.has(importer)) continue;
      const reached = importedSource(sources.get(file) ?? "", bindings);
      if (throughNames && !throughNames.some((name) => mentions(reached, name))) continue;
      const names = bindings.map((binding) => binding.local);
      walk(
        importer,
        offered ?? renderedProvider(sources.get(importer) ?? "", names, copy),
        new Set([...seen, importer]),
        names,
        file === consumer ? copy.required(consumer, reached) : needed,
      );
    }
  };
  walk(consumer, null, new Set([consumer]), null, copy.required(consumer, sources.get(consumer)));
  return results;
}

const isDiverConsumer = (source) => /(?<!function )\buse(?:Boundary)?Translations\(/.test(source);
const isStaffConsumer = (source) => /(?<!function )\buseStaffTranslations\(/.test(source);

/** The modules handed a consumer's translator, whose keys its provider must carry too. */
async function wordingHelpers(root, file, source) {
  const found = [];
  for (const [, specifier] of source.matchAll(/^import\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gm)) {
    const base = specifier.startsWith("@/")
      ? path.join(root, "src", specifier.slice(2))
      : path.resolve(path.dirname(file), specifier);
    if (!specifier.startsWith("@/") && !specifier.startsWith(".")) continue;
    if (/\/i18n\/(?:staff-messages|use-staff-translations)$/.test(base)) continue;
    for (const candidate of [`${base}.ts`, `${base}.tsx`]) {
      const helper = await readFile(candidate, "utf8").catch(() => "");
      if (/\bStaffTranslator\b/.test(helper)) found.push(withoutComments(helper));
    }
  }
  return found.join("\n");
}

/** Every problem under `root`. */
export async function providerProblems(root = process.cwd()) {
  const app = path.join(root, "src/app");
  const rel = (file) => path.relative(root, file).replaceAll(path.sep, "/");
  const sources = new Map(
    sourceFiles(path.join(root, "src"))
      .filter((file) => !/\.test-support\.tsx?$/.test(file) && !rel(file).startsWith("src/test/"))
      .map((file) => [file, withoutComments(readFileSync(file, "utf8"))]),
  );
  const messages = (await loadMessages(root))["en-US"];
  const problems = [];
  const graph = importerGraph(root, sources);
  const check = (consumer, copy) => {
    let routes = 0;
    for (const { file, needed, offered } of compositionOffers(
      app,
      consumer,
      sources,
      graph,
      copy,
    )) {
      const where = file === consumer ? rel(file) : `${rel(file)} (rendering ${rel(consumer)})`;
      if (!file.startsWith(app + path.sep)) {
        if (copy.everyUseReachesAPage)
          problems.push(
            `${where}: calls ${copy.hook}, and no page imports it by name; import it from its own file`,
          );
        continue;
      }
      routes++;
      if (!offered) {
        problems.push(
          `${where}: calls ${copy.hook} with no ${copy.provider} in any ancestor segment`,
        );
        continue;
      }
      const missing = [...needed].filter((path) => !underAny(offered)(path));
      if (missing.length > 0)
        problems.push(`${where}: provider is missing namespace(s) ${missing.join(", ")}`);
    }
    return routes;
  };

  const diverKeys = new Set(Object.keys(messages.diver));
  const diver = diverCopy(root, sources, diverKeys);
  const consumers = [...sources].filter(([, source]) => isDiverConsumer(source));
  const routes = new Map(consumers.map(([file]) => [file, check(file, diver)]));

  const staffKeys = new Set(Object.keys(messages.staff));
  const staffConsumers = [...sources].filter(([, source]) => isStaffConsumer(source));
  for (const [file, source] of staffConsumers)
    check(file, staffCopy(staffKeys, source, await wordingHelpers(root, file, source)));

  // Guards the guard: a shared consumer the graph must trace, and the error
  // boundaries that must keep reading copy, so a silent move cannot empty a pass.
  const shared = path.join(root, "src/components/BookingPartyFields.tsx");
  if (
    ![...requiredNamespaces(sources.get(shared) ?? "", diverKeys)].some((key) =>
      /^party\b/.test(key),
    )
  ) {
    problems.push(
      "src/components/BookingPartyFields.tsx moved or stopped reading `party`; update this guard",
    );
  } else if (!routes.get(shared)) {
    problems.push(
      "BookingPartyFields.tsx has no src/app importer; the shared-consumer pass is empty",
    );
  }
  const withCopy = [...sources]
    .filter(
      ([file, source]) =>
        path.basename(file) === "error.tsx" &&
        file.startsWith(app + path.sep) &&
        source.includes('useBoundaryTranslations("errorBoundary")'),
    )
    .map(([file]) => path.relative(app, file).replaceAll(path.sep, "/"))
    .sort();
  if (JSON.stringify(withCopy) !== JSON.stringify(ERROR_BOUNDARIES_WITH_COPY)) {
    problems.push(
      `the error boundaries reading errorBoundary copy changed: found ${withCopy.join(", ")}; update ERROR_BOUNDARIES_WITH_COPY on purpose`,
    );
  }
  return { problems, consumers: consumers.length, staffConsumers: staffConsumers.length };
}

async function main() {
  const { problems, consumers, staffConsumers } = await providerProblems();
  if (problems.length > 0) {
    console.error(`Client copy without a provider:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `intl-providers: ${consumers} client consumers of diver copy and ${staffConsumers} of staff copy sit under a provider`,
  );
}

if (import.meta.main) await main();
