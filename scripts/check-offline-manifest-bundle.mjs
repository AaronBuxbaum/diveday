import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { withoutComments } from "./source-tree.mjs";

// The offline boat manifest ships exactly the staff namespaces its view and the `@/i18n` helpers it imports can reach, and never the full staff bundle: a reached namespace it does not ship renders as a raw dotted key on a roll-call row.
//
// @guard offline-manifest-bundle
// @rule i18n

const GUARD = "offline-manifest-bundle";
export const VIEW = "src/features/boarding/offline-manifest/OfflineManifestView.tsx";
export const VIEW_SECTIONS = [
  "src/features/boarding/offline-manifest",
  "src/features/boarding/manifest-deck",
];
export const MODULE = "src/i18n/offline-manifest-messages.ts";
export const TRANSLATOR = "src/i18n/manifest-translator.ts";
export const FALLBACK = "src/i18n/message-fallback.ts";
export const STAFF_NAMESPACES = "src/i18n/locales/en-US/staff";
export const SHIPPED = ["manifest", "shared"];
const LOCALE_IMPORTS = 6;
const FIX =
  "Read the key through a namespace the module ships (manifest or shared), or add its JSON to src/i18n/offline-manifest-messages.ts for both locales and to SHIPPED in scripts/check-offline-manifest-bundle.mjs.";

function lineAt(source, index) {
  return source.slice(0, index).split("\n").length;
}

export function isViewFile(relative) {
  return /\.tsx?$/.test(relative) && !relative.includes(".test.");
}

export function staffNamespacesIn(source, known) {
  const code = withoutComments(source);
  const found = [];
  for (const match of code.matchAll(/["`]([a-zA-Z]+)\.[a-zA-Z$][\w.${}]*["`]/g)) {
    if (known.includes(match[1])) found.push({ namespace: match[1], key: match[0] });
  }
  return found;
}

function lineOf(source, text) {
  const index = source.indexOf(text);
  return index < 0 ? 1 : lineAt(source, index);
}

export function reachableModules(viewFiles, read, exists) {
  const view = viewFiles.map((file) => read(file)).join("\n");
  const imported = [...view.matchAll(/from "@\/i18n\/([a-z-]+)"/g)]
    .map((match) => `src/i18n/${match[1]}.ts`)
    .filter((file) => exists(file));
  return [...viewFiles, ...new Set(imported)];
}

export function bundleProblems({ viewFiles, read, exists, known }) {
  const problems = [];
  if (known.length <= 20)
    problems.push(
      `${STAFF_NAMESPACES}: ${known.length} staff namespaces found, expected more than 20; the scan is broken.`,
    );
  const modules = reachableModules(viewFiles, read, exists);
  if (modules.length <= viewFiles.length)
    problems.push(`${VIEW}: the import scan found no @/i18n modules; the scan is broken.`);
  const reached = new Set();
  for (const file of modules) {
    const source = read(file);
    for (const { namespace, key } of staffNamespacesIn(source, known)) {
      reached.add(namespace);
      if (!SHIPPED.includes(namespace))
        problems.push(
          `${file}:${lineOf(source, key)}: ${key} is reachable from the offline manifest but ${MODULE} does not ship "${namespace}", so it would render as a raw dotted key. ${FIX}`,
        );
    }
  }
  if (reached.size === 0) problems.push(`${VIEW}: found no staff keys at all; the scan is broken.`);
  for (const namespace of SHIPPED.filter((name) => !reached.has(name)))
    problems.push(
      `${MODULE}: ships "${namespace}", which the offline manifest never reaches; drop it from the bundle and from SHIPPED.`,
    );
  const viewKeys = [
    ...new Set(
      viewFiles.flatMap((file) => staffNamespacesIn(read(file), known).map((k) => k.namespace)),
    ),
  ].sort();
  if (viewKeys.join(",") !== [...SHIPPED].sort().join(","))
    problems.push(
      `${VIEW_SECTIONS.join(" and ")}: the view's own files read ${viewKeys.join(", ") || "no namespace"}, expected ${SHIPPED.join(", ")}.`,
    );
  for (const file of viewFiles) {
    const source = read(file);
    if (source.includes('from "@/i18n/staff-messages"'))
      problems.push(
        `${file}:${lineOf(source, 'from "@/i18n/staff-messages"')}: imports the full staff bundle into the offline manifest's client graph. Use offlineManifestTranslator from @/i18n/offline-manifest-messages.`,
      );
  }
  const module = read(MODULE);
  if (module.includes("./staff-messages"))
    problems.push(
      `${MODULE}:${lineOf(module, "./staff-messages")}: imports the full staff bundle. Import the shipped namespaces' JSON directly.`,
    );
  if (!module.includes('from "./manifest-translator"'))
    problems.push(`${MODULE}: no longer imports ./manifest-translator.`);
  const translator = read(TRANSLATOR);
  if (!translator.includes('from "./message-fallback"'))
    problems.push(`${TRANSLATOR}: no longer imports ./message-fallback.`);
  const wording = translator.match(/^import (?!type ).*from "\.\/(?:locales\/|staff-messages)/m);
  if (wording)
    problems.push(
      `${TRANSLATOR}:${lineAt(translator, wording.index ?? 0)}: imports wording, which every manifest page would then download in both languages. Import its type only.`,
    );
  const fallback = read(FALLBACK);
  const fallbackImport = fallback.match(/^\s*import\s/m);
  if (fallbackImport)
    problems.push(
      `${FALLBACK}:${lineAt(fallback, fallbackImport.index ?? 0)}: imports a module, which the offline manifest would then download too. Keep it import-free.`,
    );
  const localeImports = [...module.matchAll(/from "\.\/locales\/[^"]+"/g)];
  if (localeImports.length !== LOCALE_IMPORTS)
    problems.push(
      `${MODULE}: ${localeImports.length} locale imports, expected ${LOCALE_IMPORTS} (manifest, shared and words, in two locales).`,
    );
  return problems;
}

function main() {
  const root = process.cwd();
  const read = (file) => readFileSync(path.join(root, file), "utf8");
  const exists = (file) => existsSync(path.join(root, file));
  const sections = VIEW_SECTIONS.flatMap((folder) =>
    readdirSync(path.join(root, folder))
      .filter((file) => isViewFile(file))
      .map((file) => `${folder}/${file}`),
  );
  const known = readdirSync(path.join(root, STAFF_NAMESPACES))
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.replace(/\.json$/, ""));
  const problems = bundleProblems({
    viewFiles: [...new Set([VIEW, ...sections])],
    read,
    exists,
    known,
  });
  if (problems.length > 0) {
    console.error(`${GUARD}:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`${GUARD}: the offline manifest reaches and ships exactly ${SHIPPED.join(" and ")}`);
}

if (import.meta.main) main();
