import { parseSync } from "oxc-parser";

const CHECK_SCRIPT = /^scripts\/(?!.*\.test\.mjs$)(?!mutation\/fixtures\/).+\.mjs$/;
const TSCONFIG = /^(?!\.agents\/|\.claude\/)(?:.+\/)?tsconfig[^/]*\.json$/;
const WORKFLOW = /^\.github\/.+\.ya?ml$/;
const OXLINT = /(?:^|\/)\.?oxlint[^/]*\.json$/;
const EXCEPTION_LIST = /ALLOW|EXEMPT|EXCEPT|GRANDFATHER|BLOCKING_|UNLAYERED|UNSNAPSHOTTED/;

/** @typedef {Map<string, string[]>} Exceptions */

/** @param {string} file */
export function holdsSettings(file) {
  return (
    file === "biome.json" ||
    OXLINT.test(file) ||
    TSCONFIG.test(file) ||
    WORKFLOW.test(file) ||
    CHECK_SCRIPT.test(file)
  );
}

/** @param {string} source */
function parseJson(source) {
  return JSON.parse(source.replace(/^\s*\/\/.*$/gm, ""));
}

/** @param {unknown} rules @returns {string[]} */
function rulesOff(rules) {
  if (rules === null || typeof rules !== "object") return [];
  return Object.entries(rules).flatMap(([name, value]) => {
    const level = Array.isArray(value) ? value[0] : (value?.level ?? value);
    if (level === "off" || level === "none" || level === "allow") return [name];
    return rulesOff(value);
  });
}

/** @param {unknown} patterns @returns {string[]} */
const negated = (patterns) =>
  Array.isArray(patterns)
    ? patterns.filter((pattern) => typeof pattern === "string" && pattern.startsWith("!"))
    : [];

/** @param {any} rules */
const ruleNames = (rules) =>
  Object.values(rules ?? {})
    .flatMap((group) => Object.keys(group))
    .join(", ");

/** @param {string} source @returns {Exceptions} */
function biomeExceptions(source) {
  const config = parseJson(source);
  /** @type {Exceptions} */
  const found = new Map([
    ["files no rule reads", negated(config.files?.includes)],
    ["rules switched off", rulesOff(config.linter)],
  ]);
  for (const { includes, plugins, linter } of config.overrides ?? []) {
    const rule = plugins?.join(", ") || ruleNames(linter?.rules) || "domains";
    const place = `files outside ${rule}`;
    found.set(place, [...(found.get(place) ?? []), ...negated(includes)]);
    found.get("rules switched off")?.push(...rulesOff(linter));
  }
  return found;
}

/** @param {string} source @returns {Exceptions} */
function oxlintExceptions(source) {
  const config = parseJson(source);
  const layers = [config, ...(config.overrides ?? [])];
  return new Map([
    ["files no rule reads", config.ignorePatterns ?? []],
    ["files a rule skips", layers.flatMap((layer) => layer.excludeFiles ?? [])],
    ["rules switched off", layers.flatMap((layer) => rulesOff(layer.rules))],
  ]);
}

/** @param {any} node @returns {any} */
function collectionOf(node) {
  if (node?.type === "NewExpression") return collectionOf(node.arguments[0]);
  if (node?.type === "CallExpression") return collectionOf(node.arguments[0]);
  return node;
}

/** @param {string} source @param {string} file @returns {Exceptions} */
function listExceptions(source, file) {
  /** @type {Exceptions} */
  const found = new Map();
  for (const statement of parseSync(file, source).program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type !== "VariableDeclaration") continue;
    for (const { id, init } of declaration.declarations) {
      if (id.type !== "Identifier" || !EXCEPTION_LIST.test(id.name)) continue;
      const list = collectionOf(init);
      const entries = list?.elements ?? list?.properties;
      if (!entries) continue;
      found.set(
        id.name,
        entries.map((/** @type {any} */ entry) => source.slice(entry.start, entry.end)),
      );
    }
  }
  return found;
}

/** @param {string} source @returns {Exceptions} */
function workflowExceptions(source) {
  const lines = source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^(?:- )?continue-on-error:\s*(?!false\b)\S/.test(line));
  return new Map([["steps allowed to fail", lines]]);
}

/**
 * @param {string} source
 * @param {string} file
 * @returns {Exceptions}
 */
export function settingsExceptions(source, file) {
  if (source === "") return new Map();
  if (file === "biome.json") return biomeExceptions(source);
  if (OXLINT.test(file)) return oxlintExceptions(source);
  if (TSCONFIG.test(file))
    return new Map([["files the types skip", parseJson(source).exclude ?? []]]);
  if (WORKFLOW.test(file)) return workflowExceptions(source);
  return CHECK_SCRIPT.test(file) ? listExceptions(source, file) : new Map();
}

const FIX =
  "Make the code meet the rule instead of listing it. If it truly cannot, ask Aaron; the H- decision that allows it names this file and this entry.";

/**
 * @param {{ file: string, before: Exceptions, after: Exceptions, added: boolean }[]} files
 * @param {(file: string, entry: string) => boolean} allowed
 */
export function judgeSettings(files, allowed) {
  return files.flatMap(({ file, before, after, added }) =>
    [...after].flatMap(([place, entries]) => {
      const known = before.get(place);
      const newRuleSayingWhereItApplies = known === undefined && (added || file === "biome.json");
      if (newRuleSayingWhereItApplies) return [];
      const fresh = [...entries];
      for (const entry of known ?? []) {
        const at = fresh.indexOf(entry);
        if (at !== -1) fresh.splice(at, 1);
      }
      const extra = entries.length - (known?.length ?? 0);
      const refused = fresh.filter((entry) => !allowed(file, entry));
      if (extra <= 0 || refused.length === 0) return [];
      return [
        `${file}, ${place}: ${extra} more than before (${refused.map((entry) => entry.replace(/\s+/g, " ").slice(0, 120)).join("; ")}). ${FIX}`,
      ];
    }),
  );
}
