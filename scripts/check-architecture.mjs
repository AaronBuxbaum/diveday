import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";
import { collectSubstrateLeaves } from "./substrate-leaves.mjs";
import { isDataModule, surfaceReaders } from "./surface-readers.mjs";

/**
 * Layout invariants (docs ADR 20260730-feature-module-contracts, ADR 20261121-feature-areas).
 *
 * 1. **Dependency direction.** Domain (`src/lib`) and data (`src/db`) code must
 *    never import from `src/app` or from `src/features`. They sit below both:
 *    a feature composes them, not the other way round. Without this a "shared
 *    helper" quietly acquires a route's or a feature's dependencies and stops
 *    being testable without them. The same direction holds one level up:
 *    shared UI (`src/components`) and copy plumbing (`src/i18n`) are composed
 *    *by* routes, so neither may import from `src/app`, and `src/i18n` — a
 *    lib-level layer — may not import shared UI or feature modules either
 *    (review finding ARCH-2: these two roots previously floated under no rule).
 *
 * 2. **Seams the direction table cannot say**, because each is about
 *    *what kind* of import crosses rather than whether any may:
 *    - `src/lib` → `src/db` *value* imports. `src/lib` is the framework-free
 *      domain layer (`.claude/rules/domain.md`): a type from a db module is a
 *      shape it may name, but a value import puts a query, and through
 *      `src/db/client.ts` the whole database bootstrap, under a module that
 *      is supposed to be testable without one. A lib file that needs to read
 *      is a loader, and a loader lives in `src/db` or a feature module.
 *    - `src/app` → `drizzle-orm`. A route that builds its own query is a query
 *      no `src/db` test covers and no tenant-scope reader sees; it becomes a
 *      named function in `src/db` instead (routes stay thin, AGENTS.md).
 *    - `src/lib` → `drizzle-orm` (value imports): the same reason one level down.
 *      A lib file that builds a query is a loader in disguise; the query half is a
 *      named function in `src/db`, the twin the name pairs already model.
 *    - `src/db` → the translators (`@/i18n/messages`, `@/i18n/staff-messages`,
 *      value imports): `src/db` returns codes and data and the caller words them.
 *      An outbound message is worded by its renderer in `src/lib/messages/notifications/`
 *      (`reminder-text.ts`, `staff-push.ts`, `reply-keyword-text.ts`, …), which
 *      the db sender calls with a locale and the facts. Today's queue still
 *      words its rows and is banked until the Today move (issue #2756).
 *    - Anything outside `src/db` → `@/db/trips/trips-*`. The trips modules are
 *      reached through the `@/db/trips/trips` barrel (AGENTS.md route map), so a
 *      sibling can be split or merged without a repo-wide edit. A trip page's
 *      surface reader (`trip-overview.ts`, …) is not a trips sibling and is
 *      imported by name. The trips area folder has no index because about a
 *      hundred db modules read `trips-live` and `trips-queries` by file, which a
 *      folder's door (rule 5) would refuse. The seed scenarios are a
 *      folder, `src/db/seed/`, and rule 5 keeps them behind its index.
 *    - `src/lib` and `src/db` → `src/i18n` *value* imports (issue #2772). Words are chosen
 *      in a renderer: the page, the message (`src/lib/messages/notifications/**`) and the file.
 *      The rest returns codes and keys. A type is a shape and passes.
 *    Test code is exempt from all of these (test files, `src/test/`, and the e2e
 *    fixture routes under `src/app/api/test/`): a test builds and inspects its
 *    own rows, and that is not a layering decision.
 *
 * 3. **Features live in areas, and a concept has one door** (ADR 20261121-feature-areas).
 *    `src/features/<area>/` is a folder named for a part of the shop, with a `README.md`
 *    saying what it owns; nothing else sits directly under `src/features`. A concept in an
 *    area is either one file (`<area>/<concept>.ts`, its tests beside it as
 *    `<concept>.test.ts` and `<concept>.<case>.test.ts`) or a folder with an `index.ts`.
 *    From outside a concept, `@/features/<area>/<concept>` is the only importable form,
 *    whether it names the file or the folder's index; nothing deeper. Inside one concept
 *    folder any file may import any sibling. That is what makes the internals genuinely
 *    internal: a file can be split, renamed, or merged without a repo-wide edit, and the
 *    concept's surface is reviewable in one file rather than inferred from every call site.
 *
 * 5. **An index is a door.** A directory under `src/lib` or `src/db`, or a
 *    concept folder inside one of their area folders, that contains an
 *    `index.ts` is a module, and from outside it only the index is importable: a file beside it is the module's own, free
 *    to be split or merged without a repo-wide edit, and adding a function to
 *    a sibling does not publish it. (`src/features` concepts say the same in
 *    rule 3.) Tests are exempt, like every seam.
 *
 * 6. **A staff page reads through one reader** (issue #2757). Every
 *    `page.tsx` under `src/app/shop` value-imports at most one `@/db/*` module:
 *    the surface reader that answers that page's question in one call
 *    (`.claude/rules/db.md`, "Two kinds of module"). A permission the page
 *    needs, a constant it renders and the rows it lists come back from that
 *    reader, so a page's question has one place to be answered and one
 *    query budget to hold. A type import is a shape and passes; a Server
 *    Action file and a component are not pages.
 *
 * 7. **A table module writes by transition** (issue #2757). An exported
 *    `src/db` function is never named `update…` or `save…`: a write is named
 *    for what happened to the row (`record`, `mark`, `issue`, `claim`,
 *    `release`, `consume`, `restore`, `cancel`, `edit`), so a grep for a
 *    transition finds every place it is written.
 *
 * 4. **Server-only modules stay out of client bundles.** A module in
 *    `SERVER_ONLY_MODULES` (or a `libphonenumber-js` import) must not be
 *    reachable by value imports from any `"use client"` file. The phone line-type
 *    metadata is about 100 kB the browser has no use for (ADR
 *    20261014-phone-line-type-metadata); the repo has no `server-only` package, so the
 *    import graph is the only thing keeping it out, and this walks it. The walk stops at a
 *    `"use server"` module (a Server Action file): a client file gets a call stub for it, and
 *    nothing it imports reaches the browser (issue #3635).
 *
 * 9. **Leaving a concept folder names the target by `@/`.** Inside `src/features` a
 *    relative `../` import that lands outside the importer's own concept is refused,
 *    tests included: `../../lib/x` breaks the day either file moves, and a grep for
 *    `@/db/messages/notifications` should find every caller. Siblings keep `./`.
 *
 * 10. **A test reset stays in tests.** A module whose state outlives a test exports one
 *    `__resetForTests`, and only test code (tests, `*.test-support.*`, `src/test/`) may
 *    import it: a production caller that forgot a cache would forget it for every user.
 *
 * 8. **Substrate leaves own a concept** (issue #2753, ADR 20261121-feature-areas).
 *    A production file with no other production substrate importer belongs in a feature
 *    area, unless its exact path explains a retained primitive in substrate-primitives.json.
 *    Type-only, dynamic, nested and index imports count; tests and fixtures do not.
 *    The separate architecture-leaves ratchet cannot hide new boundary debt.
 *
 * ## The ratchet
 *
 * Widening the forbidden table found pre-existing debt (shared components in
 * `src/components/today/` importing server actions from `src/app/actions/`),
 * and unwinding it means moving files, not deleting an import — too structural
 * to mass-fix in the change that adds the rule. So, exactly like
 * `check-copy.mjs`, its section of `scripts/ratchets.json` records how many violations
 * each file still carries. A file not in the baseline may have none, a file's
 * count may never rise, and a count that falls must be banked in the same
 * change (`node scripts/check-architecture.mjs --write`, which refuses to
 * raise anything; `--absorb` records growth arriving from a merge). The
 * baseline can only ever go down. There is no inline-disable comment on
 * purpose: the escape hatch is a reviewable baseline entry, nothing else.
 */

const ROOT = process.cwd();
/** Rule 6: every `page.tsx` under here is a staff page. */
const STAFF_PAGES_ROOT = "src/app/shop";
/** Rule 7: an exported `src/db` function named for a vague write. */
const VAGUE_WRITER = /export\s+(?:async\s+)?function\s+((?:update|save)[A-Z]\w*)/g;
const FEATURES_DIR = "src/features";
const TEST_RESET_IMPORT =
  /import\s*(?:type\s*)?\{[^}]*\b__resetForTests\b[^}]*\}\s*from\s*["']([^"']+)["']/g;
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

/**
 * Every form an import takes. The first alternation covers `import x from`,
 * `export … from`, dynamic `import(…)`, and `require(…)`; the second covers
 * the bare side-effect form — `import "@/app/x"` — which the original pattern
 * missed entirely (review finding ARCH-2), so a file could take a banned
 * dependency invisibly as long as it didn't bind a name to it.
 */
export const importPattern =
  /(?:from\s+|import\s*\(|require\s*\()\s*["']([^"']+)["']|\bimport\s+["']([^"']+)["']/g;

/** Layers that may not import from these prefixes. */
export const forbidden = [
  { root: "src/lib", banned: ["src/app", "src/features"] },
  { root: "src/db", banned: ["src/app", "src/features"] },
  { root: "src/features", banned: ["src/app"] },
  {
    root: "src/components",
    banned: ["src/app", "src/features"],
    // Signing out wipes what this device holds of the last staffer, the offline copies'
    // medical words included, and both shared sign-out doors (the identity menu, the
    // palette) are shared UI; the wipe is the one shared file that reaches those stores.
    allowed: {
      "src/components/forget-device.ts": [
        "src/features/boarding/offline",
        "src/features/boarding/medical-alert-reveal",
      ],
    },
  },
  // The service worker is a fourth composition root (ADR
  // 20260804-manifest-web-push): it is compiled separately and composes the
  // offline store's door the way a route composes a feature, so it sits beside
  // `src/app` rather than under it. Listed for the same reason ARCH-2 listed
  // components and i18n — a root that floats under no rule is one nobody
  // notices growing an upward import.
  { root: "src/worker", banned: ["src/app", "src/components"] },
  { root: "src/i18n", banned: ["src/app", "src/features", "src/components"] },
];

/**
 * The import seams the forbidden table cannot express (rule 2 above). Each
 * names the importing roots it watches, the targets it refuses, and whether a
 * type-only import is let through.
 */
export const seams = [
  {
    roots: ["src/lib"],
    refuses: (target) => target !== null && isWithin(target, "src/db"),
    typeOnlyAllowed: true,
    message: (file, specifier) =>
      `${file}: value-imports ${specifier} — src/lib is the framework-free domain layer; a type import is fine, a loader belongs in src/db or a feature module`,
  },
  {
    roots: ["src/lib"],
    refuses: (_target, specifier) => /^drizzle-orm(?:\/|$)/.test(specifier),
    typeOnlyAllowed: true,
    message: (file, specifier) =>
      `${file}: value-imports ${specifier} — src/lib is the framework-free domain layer and builds no query; the query half is a named function in src/db (the twin the name pairs already model)`,
  },
  {
    // Words are chosen in a renderer and nowhere else (issue #2772, ADR
    // 20260731-domain-layer-copy-leaks): the page, the message (the notification
    // senders), the file (`src/db/export/index.ts`) and the palette's spoken answer (`src/lib/palette-answer.ts`). Everything else in `src/lib` and `src/db` hands back
    // codes and keys, so a translator defaulting to "en-US" cannot hide in a domain
    // function. A type (`StaffMessageKey`, `StaffTranslator`) is a shape and passes.
    roots: ["src/lib", "src/db"],
    exempt: (file) => {
      const normal = file.replaceAll(path.sep, "/");
      // The third renderer is the file: the export writes a document in the shop's language.
      // The fourth is the palette answer: a sentence written for the asker, in the asker's language.
      return (
        normal.startsWith("src/lib/messages/notifications/") ||
        normal === "src/db/export/index.ts" ||
        normal === "src/lib/palette-answer.ts"
      );
    },
    refuses: (target) =>
      target !== null &&
      isWithin(target, "src/i18n") &&
      path.normalize(target) !== path.normalize("src/i18n/settings"),
    typeOnlyAllowed: true,
    message: (file, specifier) =>
      `${file}: value-imports ${specifier} — src/lib and src/db return codes and keys; the page, the message or the file words them (a type import is fine)`,
  },
  {
    // Staff copy never reaches an anonymous page (ADR 20260811-staff-copy-provider): the staff
    // provider and its hook are named only from the staff surface, so a diver or token layout
    // cannot mount a `staff` namespace. A type import is a shape and passes.
    roots: ["src/app", "src/components", "src/features", "src/lib", "src/worker"],
    exempt: (file) => {
      const normal = file.replaceAll(path.sep, "/");
      return normal.startsWith("src/app/shop/") || normal.startsWith("src/app/offline-manifest/");
    },
    refuses: (target) =>
      target !== null &&
      (path.normalize(target) === path.normalize("src/i18n/StaffIntlProvider") ||
        path.normalize(target) === path.normalize("src/i18n/use-staff-translations")),
    typeOnlyAllowed: true,
    message: (file, specifier) =>
      `${file}: imports ${specifier} — a staff namespace may only be provided from src/app/shop or src/app/offline-manifest, so staff copy never reaches an anonymous page`,
  },
  {
    roots: ["src/app"],
    refuses: (_target, specifier) => /^drizzle-orm(?:\/|$)/.test(specifier),
    typeOnlyAllowed: false,
    message: (file, specifier) =>
      `${file}: imports ${specifier} — a route never builds its own query; name it in src/db`,
  },
  {
    roots: ["src/app", "src/components", "src/features", "src/lib", "src/worker", "src/i18n"],
    refuses: (target) =>
      target !== null &&
      path.dirname(target) === "src/db/trips" &&
      !/\.test-support$/.test(target) &&
      /^trips-/.test(path.basename(target)),
    typeOnlyAllowed: false,
    message: (file, specifier) =>
      `${file}: imports ${specifier} — reach the trips modules through the "@/db/trips/trips" barrel`,
  },
];

/** Modules a client bundle must never reach, by value import, at any depth. */
export const SERVER_ONLY_MODULES = [
  "src/features/after-the-dive/logbook-connections/index.ts",
  // CSV setup shares header grammar; the complete vendor decoders stay on the server.
  "src/lib/after-the-dive/computer-import/index.ts",
  "src/features/messages/phone-line-type.ts",
  "src/lib/money/payments/stripe-keys.ts",
  "src/lib/money/payments/stripe-client.ts",
  "src/features/money/payments/webhook.ts",
];
const SERVER_ONLY_PACKAGE = /^libphonenumber-js(?:\/|$)/;

const MODULE_ROOTS = ["src/lib", "src/db"];

/** Every `src/lib/<name>` and `src/db/<name>` directory that has an `index.ts(x)`. */
async function moduleDirectories(root) {
  const modules = [];
  for (const moduleRoot of MODULE_ROOTS) {
    let entries = [];
    try {
      entries = await readdir(path.join(root, moduleRoot), { withFileTypes: true });
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    for (const entry of entries.filter((item) => item.isDirectory())) {
      const directory = `${moduleRoot}/${entry.name}`;
      if (await hasIndex(root, directory)) {
        modules.push(directory);
        continue;
      }
      // An area folder has no door; each concept folder inside it with an index is one.
      const concepts = await readdir(path.join(root, directory), { withFileTypes: true });
      for (const concept of concepts.filter((item) => item.isDirectory())) {
        const conceptDirectory = `${directory}/${concept.name}`;
        if (await hasIndex(root, conceptDirectory)) modules.push(conceptDirectory);
      }
    }
  }
  return modules;
}

async function hasIndex(root, directory) {
  for (const index of ["index.ts", "index.tsx"]) {
    try {
      await stat(path.join(root, directory, index));
      return true;
    } catch {}
  }
  return false;
}

/** The repo file a specifier names, or null for a package or a file not on disk. */
async function resolveFile(root, importer, specifier) {
  const base = resolveSpecifier(importer, specifier);
  if (!base) return null;
  const candidates = [
    base,
    ...[".ts", ".tsx", ".js", ".mjs"].map((extension) => base + extension),
    ...[".ts", ".tsx"].map((extension) => path.join(base, `index${extension}`)),
  ];
  for (const candidate of candidates) {
    try {
      if ((await stat(path.join(root, candidate))).isFile()) return candidate;
    } catch {}
  }
  return null;
}

/**
 * Rule 4: from each `"use client"` file, follow value imports; a server-only
 * module or package reached anywhere on the way is a violation on that file.
 */
async function clientReachViolations(root, record) {
  const sources = new Map();
  const read = async (file) => {
    if (!sources.has(file)) sources.set(file, await readFile(path.join(root, file), "utf8"));
    return sources.get(file);
  };
  const reach = new Map();
  const reaches = async (file) => {
    if (reach.has(file)) return reach.get(file);
    reach.set(file, null);
    let found = null;
    if (startsWithDirective(await read(file), "use server")) return null;
    for (const { specifier, typeOnly } of importsOf(await read(file))) {
      if (typeOnly) continue;
      if (SERVER_ONLY_PACKAGE.test(specifier)) {
        found = specifier;
        break;
      }
      const target = await resolveFile(root, file, specifier);
      if (!target) continue;
      if (SERVER_ONLY_MODULES.includes(target.replaceAll(path.sep, "/"))) {
        found = target;
        break;
      }
      found = await reaches(target);
      if (found) break;
    }
    reach.set(file, found);
    return found;
  };
  for (const file of await walk(root, "src")) {
    if (isTestFile(file)) continue;
    const contents = await read(file);
    if (!startsWithUseClient(contents)) continue;
    const found = await reaches(file);
    if (found) {
      record(
        file,
        `${file.replaceAll(path.sep, "/")}: a "use client" file reaches server-only ${found} — the browser would download it; keep the import on the server side`,
      );
    }
  }
}

/** True when the first statement is a "use client" directive, after leading comments. */
function startsWithUseClient(contents) {
  return startsWithDirective(contents, "use client");
}

/**
 * True when the first statement is the `directive` string, after leading comments. A
 * `"use server"` module imported from a client file is a reference the framework swaps in, not
 * code the browser downloads, so the reach walk stops there.
 */
function startsWithDirective(contents, directive) {
  let rest = contents.trimStart();
  for (;;) {
    if (rest.startsWith("/*")) {
      const end = rest.indexOf("*/");
      if (end < 0) return false;
      rest = rest.slice(end + 2).trimStart();
    } else if (rest.startsWith("//")) {
      const end = rest.indexOf("\n");
      if (end < 0) return false;
      rest = rest.slice(end + 1).trimStart();
    } else break;
  }
  return rest.startsWith(`"${directive}"`) || rest.startsWith(`'${directive}'`);
}

/**
 * Test code, exempt from the seams: test files, the shared harness in
 * `src/test/`, and the e2e fixture routes under `src/app/api/test/`, which
 * exist to write rows a spec needs and are closed outside the harness
 * (`src/lib/e2e-test-routes.ts`).
 */
const isTestFile = (file) => {
  const posix = file.replaceAll(path.sep, "/");
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(posix) ||
    posix.startsWith("src/test/") ||
    posix.startsWith("src/app/api/test/")
  );
};

/**
 * Every import in a file with whether it is type-only: `import type …`,
 * `export type …`, or a braced list in which every name says `type`. Static
 * statements are read whole from their first line to their `from`, which is
 * how Biome formats every one of them; a dynamic `import("…")` or a
 * `require("…")` is always a value.
 */
export function importsOf(contents) {
  const found = [];
  const lines = contents.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^\s*(?:import|export)\b/.test(lines[index])) continue;
    let statement = lines[index];
    while (
      !/\bfrom\s*["'][^"']+["']/.test(statement) &&
      !/^\s*import\s*["']/.test(statement) &&
      !/;\s*$/.test(statement) &&
      index + 1 < lines.length
    ) {
      index += 1;
      statement += `\n${lines[index]}`;
    }
    const from = statement.match(/\bfrom\s*["']([^"']+)["']/);
    const bare = statement.match(/^\s*import\s*["']([^"']+)["']/);
    const specifier = from?.[1] ?? bare?.[1];
    if (!specifier) continue;
    found.push({ specifier, typeOnly: from ? isTypeOnlyClause(statement) : false });
  }
  for (const match of contents.matchAll(/(?:\bimport|\brequire)\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    found.push({ specifier: match[1], typeOnly: false });
  }
  return found;
}

function isTypeOnlyClause(statement) {
  const clause = statement
    .replace(/\bfrom\s*["'][^"']+["'][\s;]*$/, "")
    .replace(/^\s*(?:import|export)\s+/, "")
    .trim();
  if (/^type\b/.test(clause)) return true;
  const braced = clause.match(/^\{([\s\S]*)\}$/);
  if (!braced) return false;
  const names = braced[1]
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return names.length > 0 && names.every((name) => /^type\s/.test(name));
}

async function walk(root, relativeDirectory) {
  return filesUnder(
    relativeDirectory,
    (directory) => readdir(path.join(root, directory), { withFileTypes: true }),
    (_relativePath, entry) => sourceExtensions.has(path.extname(entry.name)),
  );
}

/**
 * The repo-relative path an import resolves to, or null for a bare package
 * specifier. `@/x` is the tsconfig alias for `src/x`.
 */
export function resolveSpecifier(importer, specifier) {
  if (specifier.startsWith("@/")) return path.normalize(`src/${specifier.slice(2)}`);
  if (specifier.startsWith("."))
    return path.normalize(path.join(path.dirname(importer), specifier));
  return null;
}

function isWithin(target, root) {
  const normalized = path.normalize(root);
  return target === normalized || target.startsWith(`${normalized}${path.sep}`);
}

/**
 * The concept a path belongs to, as `<area>/<concept>`, else null. A folder concept is
 * its directory (`crew-and-boats/calendar-sync/feed-store` → `crew-and-boats/calendar-sync`);
 * a one-file concept is its file stem up to the first dot, so its tests share it
 * (`day/today-catch-up.postgres.test.ts` → `day/today-catch-up`).
 */
export function conceptOf(target) {
  const prefix = `${path.normalize(FEATURES_DIR)}${path.sep}`;
  if (!target.startsWith(prefix)) return null;
  const [area, entry] = target.slice(prefix.length).split(path.sep);
  if (!area || !entry) return null;
  return `${area}/${entry.split(".")[0]}`;
}

/**
 * True when `target` is a concept's door: the concept itself (`@/features/<area>/<concept>`,
 * a file or a folder's index), its folder's `index`, or the one-file concept with its
 * extension spelled out, which plain Node tooling needs.
 */
function isDoor(target, concept) {
  const base = path.normalize(`${FEATURES_DIR}/${concept}`);
  if (target === base) return true;
  if (path.dirname(target) === base)
    return /^index(?:\.[cm]?[jt]sx?)?$/.test(path.basename(target));
  const extension = path.extname(target);
  return sourceExtensions.has(extension) && target === `${base}${extension}`;
}

/**
 * Every violation in the tree, as a Map of repo-relative file (posix
 * separators, so the baseline is stable across platforms) → messages. The
 * feature-contract rule keys on the module directory, the import rules on the
 * importing file.
 */
export async function collectViolations(root = ROOT) {
  const violations = new Map();
  const record = (file, message) => {
    const key = file.replaceAll(path.sep, "/");
    if (!violations.has(key)) violations.set(key, []);
    violations.get(key).push(message);
  };

  // 1. Dependency direction.
  for (const { root: layerRoot, banned, allowed = {} } of forbidden) {
    for (const file of await walk(root, layerRoot)) {
      if (isTestFile(file)) continue;
      const contents = await readFile(path.join(root, file), "utf8");
      const allowedTargets = (allowed[file.replaceAll(path.sep, "/")] ?? []).map(path.normalize);
      for (const match of contents.matchAll(importPattern)) {
        const specifier = match[1] ?? match[2];
        const target = resolveSpecifier(file, specifier);
        if (!target) continue;
        if (allowedTargets.includes(path.normalize(target))) continue;
        for (const bannedRoot of banned) {
          if (isWithin(target, bannedRoot)) record(file, `${file}: imports ${specifier}`);
        }
      }
    }
  }

  // 2. The seams.
  for (const seam of seams) {
    for (const seamRoot of seam.roots) {
      for (const file of await walk(root, seamRoot)) {
        if (isTestFile(file) || seam.exempt?.(file)) continue;
        const contents = await readFile(path.join(root, file), "utf8");
        for (const { specifier, typeOnly } of importsOf(contents)) {
          if (typeOnly && seam.typeOnlyAllowed) continue;
          if (seam.refuses(resolveSpecifier(file, specifier), specifier)) {
            record(file, seam.message(file.replaceAll(path.sep, "/"), specifier));
          }
        }
      }
    }
  }

  // 5. An index is a door.
  const modules = await moduleDirectories(root);
  if (modules.length > 0) {
    for (const file of await walk(root, "src")) {
      if (isTestFile(file)) continue;
      const posix = file.replaceAll(path.sep, "/");
      const contents = await readFile(path.join(root, file), "utf8");
      for (const { specifier } of importsOf(contents)) {
        const target = resolveSpecifier(file, specifier)?.replaceAll(path.sep, "/");
        if (!target) continue;
        const module = modules.find((directory) => target.startsWith(`${directory}/`));
        if (!module || posix.startsWith(`${module}/`)) continue;
        if (/^index(\.[cm]?[jt]sx?)?$/.test(target.slice(module.length + 1))) continue;
        record(
          file,
          `${posix}: imports ${specifier} — ${module} is a module, reach it through "@/${module.slice(4)}" (its index.ts)`,
        );
      }
    }
  }

  // 6. A staff page reads through one reader.
  for (const file of await walk(root, STAFF_PAGES_ROOT)) {
    if (isTestFile(file) || path.basename(file) !== "page.tsx") continue;
    const readers = await surfaceReaders(root, file, { importsOf, resolveSpecifier });
    if (readers.size > 1) {
      const posix = file.replaceAll(path.sep, "/");
      for (const specifier of [...readers].sort().slice(1)) {
        record(
          file,
          `${posix}: reads ${[...readers].sort().join(", ")} — a staff page reads through requireShopSurface and one surface reader; fold ${specifier} into it`,
        );
      }
    }
  }

  // 7. Data transitions retain their names when a table module moves into a feature.
  for (const layer of ["src/db", "src/features"]) {
    for (const file of await walk(root, layer)) {
      if (isTestFile(file)) continue;
      const contents = await readFile(path.join(root, file), "utf8");
      if (
        layer === "src/features" &&
        !isDataModule(file, contents, { importsOf, resolveSpecifier })
      )
        continue;
      for (const match of contents.matchAll(VAGUE_WRITER)) {
        record(
          file,
          `${file.replaceAll(path.sep, "/")}: exports ${match[1]} — name a write by its transition (record, mark, issue, claim, release, consume, restore, cancel, edit…), never update or save`,
        );
      }
    }
  }

  // 4. Server-only modules never reach a client bundle.
  await clientReachViolations(root, record);

  // 3. Feature areas and concept doors.
  let areaEntries = [];
  try {
    areaEntries = await readdir(path.join(root, FEATURES_DIR), { withFileTypes: true });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const exists = async (file) => {
    try {
      await stat(path.join(root, file));
      return true;
    } catch {
      return false;
    }
  };
  for (const entry of areaEntries) {
    const area = `${FEATURES_DIR}/${entry.name}`;
    if (!entry.isDirectory()) {
      record(
        area,
        `${area}: sits directly under ${FEATURES_DIR} — a concept lives in an area, ${FEATURES_DIR}/<area>/<concept>`,
      );
      continue;
    }
    if (!(await exists(`${area}/README.md`))) {
      record(
        area,
        `${area}: missing README.md — every area says what it owns, what it does not, and its invariants`,
      );
    }
    const concepts = await readdir(path.join(root, area), { withFileTypes: true });
    for (const concept of concepts.filter((item) => item.isDirectory())) {
      const folder = `${area}/${concept.name}`;
      if (!(await exists(`${folder}/index.ts`)) && !(await exists(`${folder}/index.tsx`))) {
        record(
          folder,
          `${folder}: missing index.ts — a concept folder publishes one door; a concept with one source file is ${folder}.ts instead`,
        );
      }
    }
  }

  // Nothing outside a concept may reach past its door. Scanning whole
  // roots rather than a hand-listed set of subtrees: an enumerated list silently
  // stops covering `src/i18n`, `src/test`, and any directory added later, and a
  // boundary with unwatched gaps is not a boundary.
  for (const scanRoot of ["src", "e2e", "scripts"]) {
    for (const file of await walk(root, scanRoot)) {
      if (isTestFile(file)) continue;
      const importerConcept = conceptOf(path.normalize(file));
      const contents = await readFile(path.join(root, file), "utf8");
      for (const match of contents.matchAll(importPattern)) {
        const specifier = match[1] ?? match[2];
        const target = resolveSpecifier(file, specifier);
        if (!target) continue;
        if (!isWithin(target, FEATURES_DIR)) continue;
        const targetConcept = conceptOf(target);
        if (!targetConcept) {
          record(
            file,
            `${file}: imports ${specifier} — an area has no door of its own; import a concept, "@/features/<area>/<concept>"`,
          );
          continue;
        }
        // Inside the same concept, any internal file is fair game.
        if (importerConcept === targetConcept) continue;
        if (!isDoor(target, targetConcept)) {
          record(
            file,
            `${file}: deep-imports ${specifier} — go through its door, "@/features/${targetConcept}"`,
          );
        }
      }
    }
  }

  // 10. A test reset stays in tests.
  for (const file of await walk(root, "src")) {
    if (isTestFile(file) || /\.test-support\.[cm]?[jt]sx?$/.test(file)) continue;
    const contents = await readFile(path.join(root, file), "utf8");
    for (const match of contents.matchAll(TEST_RESET_IMPORT)) {
      record(
        file,
        `${file.replaceAll(path.sep, "/")}: imports __resetForTests from ${match[1]} — a test reset is for test code only`,
      );
    }
  }

  // 9. Leaving a concept folder names the target by @/.
  for (const file of await walk(root, FEATURES_DIR)) {
    const importerConcept = conceptOf(path.normalize(file));
    const contents = await readFile(path.join(root, file), "utf8");
    for (const { specifier } of importsOf(contents)) {
      if (!specifier.startsWith("../")) continue;
      const target = resolveSpecifier(file, specifier);
      if (importerConcept && conceptOf(target) === importerConcept) continue;
      record(
        file,
        `${file.replaceAll(path.sep, "/")}: imports ${specifier} — a relative path that leaves its concept folder; name it "@/${target.replaceAll(path.sep, "/").slice(4)}"`,
      );
    }
  }

  return violations;
}

/**
 * The ratchet verdict: every violation in a file with no baseline entry, every
 * file whose count rose, and every file whose count fell without the baseline
 * being lowered in the same change. Identical semantics to `check-copy.mjs`.
 */
/**
 * The banked violations split by rule, largest first, so a wave of fixes can be planned: each
 * entry is `{ rule, count, modules }`, `rule` the message's reason with its paths left out and
 * `modules` (door violations only) the module folders most often reached past, with counts.
 */
export function ruleSplit(violations) {
  const rules = new Map();
  for (const message of [...violations.values()].flat()) {
    const reason = message.split(" — ").slice(1).join(" — ");
    const door = reason.match(/^(\S+) is a module, reach it through/);
    const rule = door
      ? "past a module's door instead of through its index.ts"
      : reason.replace(/"?@\/[^\s",;]+"?/g, "<import>");
    const entry = rules.get(rule) ?? { rule, count: 0, modules: new Map() };
    entry.count += 1;
    if (door) entry.modules.set(door[1], (entry.modules.get(door[1]) ?? 0) + 1);
    rules.set(rule, entry);
  }
  return [...rules.values()]
    .sort((a, b) => b.count - a.count)
    .map(({ rule, count, modules }) => ({
      rule,
      count,
      modules: [...modules].sort((a, b) => b[1] - a[1]),
    }));
}

/** `ruleSplit` as lines for the guard's output; the five most-reached modules per door rule. */
export function renderRuleSplit(split) {
  return split.map(({ rule, count, modules }) => {
    const top = modules
      .slice(0, 5)
      .map(([module, n]) => `${module} ${n}`)
      .join(", ");
    return `- ${count}: ${rule}${top ? ` (most reached: ${top})` : ""}`;
  });
}

export function auditBaseline(violations, baselineCounts) {
  const failures = [];
  for (const [file, messages] of violations) {
    const allowed = baselineCounts[file];
    if (allowed === undefined) {
      failures.push(...messages.map((message) => message));
      continue;
    }
    if (messages.length > allowed) {
      failures.push(
        `${file}: ${messages.length} boundary violations, baseline allows ${allowed}. Fix the new import instead of raising the number.`,
      );
    }
    if (messages.length < allowed) {
      failures.push(
        `${file}: down to ${messages.length} from ${allowed} — lower the baseline in this change (\`node scripts/check-architecture.mjs --write\`).`,
      );
    }
  }
  for (const file of Object.keys(baselineCounts)) {
    if (!violations.has(file)) {
      failures.push(
        `${file}: clean or gone — remove its baseline entry (\`node scripts/check-architecture.mjs --write\`).`,
      );
    }
  }
  return failures;
}

async function main() {
  const primitives = JSON.parse(
    await readFile(path.join(ROOT, "scripts/substrate-primitives.json"), "utf8"),
  );
  const groups = [
    { guard: "architecture", violations: await collectViolations(ROOT) },
    {
      guard: "architecture-leaves",
      violations: await collectSubstrateLeaves(ROOT, { importsOf, resolveSpecifier }, primitives),
    },
  ];
  const { write, absorb } = ratchetFlags();
  let failed = false;
  for (const { guard, violations } of groups) {
    const { counts, exists } = await readCounts(ROOT, guard);
    if (write || absorb !== null) {
      const code = await bankCounts({
        root: ROOT,
        guard,
        script: "check-architecture",
        counts: violations,
        allowed: counts,
        exists,
        note: `${guard}: per-file architecture debt; node scripts/check-architecture.mjs --write banks a fall. See ADR 20261121-feature-areas.`,
        refusal: "The ratchet only turns one way — fix ownership and imports instead",
        absorb,
        summary: (files, total) => `${files} files, ${total} violations still to unwind`,
      });
      failed ||= code !== 0;
      continue;
    }
    const failures = auditBaseline(violations, counts);
    if (failures.length > 0) {
      console.error(`${guard} violations:\n${failures.map((item) => `- ${item}`).join("\n")}`);
      failed = true;
      continue;
    }
    const total = [...violations.values()].reduce((sum, messages) => sum + messages.length, 0);
    console.log(
      total > 0
        ? `${guard}: no new violations — ${total} pre-existing across ${violations.size} files still to unwind`
        : `${guard}: valid`,
    );
    if (total > 0) console.log(renderRuleSplit(ruleSplit(violations)).join("\n"));
  }
  if (failed) process.exitCode = 1;
}

if (import.meta.main) await main();
