// **The constitution's one index.** Every written rule a machine holds is one row here: its id,
// the sentence it holds, the sources that decided it (ADRs, human decisions, issues), and its
// holder, the file that goes red when the rule breaks.
//
// A holder takes one of two shapes. A **guard** is a `scripts/check-*.mjs` that `pnpm check:repo`
// spawns; `GUARDS` below is the list it spawns, so the index and the door are the same table. A
// **rule test** is a source-text test the Vitest `guards` project collects
// (`src/test/projects.ts`); `pnpm test:guards` runs them. No row is written by hand beyond the
// guard's line in `GUARDS`: the sentence is the first sentence of the holder's own header comment,
// and the sources are the ids that header cites, so a rule's reasoning lives once, beside its code.
//
// `node scripts/check-repo.mjs --list` prints the index. `scripts/check-agents.mjs` refuses a row
// whose holder is missing, has no header sentence, or cites an ADR or human decision that does
// not exist. No document states how many rules there are; the index is the count.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** Every guard `pnpm check:repo` spawns: id, then the script under `scripts/`. */
export const GUARDS = [
  ["env", "check-env.mjs"],
  ["architecture", "check-architecture.mjs"],
  ["styles", "check-styles.mjs"],
  ["page-length", "check-page-length.mjs"],
  ["comments", "check-comments.mjs"],
  ["comment-total", "check-comment-total.mjs"],
  ["effects", "check-effects.mjs"],
  ["component-state", "check-component-state.mjs"],
  ["copy-types", "check-copy-types.mjs"],
  ["route-doors", "check-route-doors.mjs"],
  ["client-values", "check-client-values.mjs"],
  ["id-params", "check-id-params.mjs"],
  ["type-casts", "check-type-casts.mjs"],
  ["form-controls", "check-form-controls.mjs"],
  ["voice", "check-voice.mjs"],
  ["db-concurrency", "check-db-concurrency.mjs"],
  ["floating-promises", "check-floating-promises.mjs"],
  ["image-sizes", "check-image-sizes.mjs"],
  ["adrs", "check-adrs.mjs"],
  ["human-decisions", "check-human-decisions.mjs"],
  ["design-canvases", "check-design-canvases.mjs"],
  ["docs", "check-doc-links.mjs"],
  ["glossary", "check-glossary.mjs"],
  ["agents", "check-agents.mjs"],
  ["context-budget", "check-context-budget.mjs"],
  ["e2e-fixtures", "check-e2e-fixtures.mjs"],
  ["e2e-hygiene", "check-e2e-hygiene.mjs"],
  ["critical-journeys", "check-critical-journeys.mjs"],
  ["stories", "check-stories.mjs"],
  ["route-coverage", "check-route-coverage.mjs"],
  ["loading-skeletons", "check-loading-skeletons.mjs"],
  ["uuid-segments", "check-uuid-segments.mjs"],
  ["notice-codes", "check-notice-codes.mjs"],
  ["scroll-preservation", "check-scroll-preservation.mjs"],
  ["vocabulary", "check-vocabulary.mjs"],
  ["icu-plurals", "check-icu-plurals.mjs"],
  ["action-pins", "check-action-pins.mjs"],
  ["text", "check-source-text.mjs"],
  ["locale", "check-locale.mjs"],
  ["copy", "check-copy.mjs"],
  ["words", "check-words.mjs"],
  ["bundle-reach", "check-bundle-reach.mjs"],
  ["migrations", "check-migrations.mjs"],
  ["migration-graph", "check-migration-graph.mjs"],
  ["mockup-mirrors", "check-mockup-mirrors.mjs"],
  ["critical-text", "check-critical-text.mjs"],
  ["ci-change-detection", "check-ci-change-detection.mjs"],
  ["node-version", "check-node-version.mjs"],
  ["closing-keywords", "check-closing-keywords.mjs"],
  ["intl-providers", "check-intl-providers.mjs"],
  ["assist-prompts", "check-assist-prompts.mjs"],
  ["db-mocks", "check-db-mocks.mjs"],
  ["source-reading-tests", "check-source-reading-tests.mjs"],
  ["import-cycles", "check-import-cycles.mjs"],
  ["offline-manifest-bundle", "check-offline-manifest-bundle.mjs"],
  ["search-expressions", "check-search-expressions.mjs"],
  ["stylesheet", "check-stylesheet.mjs"],
  ["focus-rings", "check-focus-rings.mjs"],
  ["palette", "check-palette.mjs"],
  ["label-maps", "check-label-maps.mjs"],
  ["raw-messages", "check-raw-messages.mjs"],
  ["font-faces", "check-font-faces.mjs"],
];

/**
 * The path-scoped rule file (`.claude/rules/<name>.md`) each machine holder belongs to: every
 * guard above and every GritQL rule in `scripts/lint-rules/`. `scripts/rule-tables.mjs` renders each
 * rule file's "Held by a machine" table from this and the holders' own sentences.
 */
export const RULE_FILES = {
  surfaces: [
    "actionInTry",
    "errorToast",
    "fakeLink",
    "settingsPane",
    "marketingEyebrow",
    "emptyStateActionGap",
    "statusMarkColumn",
    "dangerDisclosure",
    "menuPanel",
    "removablePhoto",
    "subTitleWrap",
    "badgeMark",
    "mockupFrame",
    "embedCredit",
    "uiPrimitives",
    "fullScreenOverlay",
    "headerLayer",
    "segmentedTrack",
    "typedCross",
    "shellTitleClass",
    "doorPictograph",
    "safetySurfaceHand",
    "formEncType",
    "noticeLookup",
    "noticeParam",
    "numberedList",
    "numberedListCss",
    "openGraph",
    "ogCardChrome",
    "ogShopCard",
    "ogOwnCard",
    "ogRootRenderer",
    "phoneJoinsWhole",
    "iconLeaf",
    "redirectInTry",
    "redirectSlugs",
    "serverExport",
    "silentCatch",
    "tripActionGates",
    "medicalAlertsHand",
    "seatsOnSale",
    "seatsRemaining",
    "buttonClassOverride",
    "bareUnderline",
    "personRowsFormatNothing",
    "chromeOffset",
    "staffDestination",
    "timezone",
    "tokenNotFound",
    "styles",
    "stylesheet",
    "focus-rings",
    "palette",
    "font-faces",
    "page-length",
    "effects",
    "component-state",
    "route-doors",
    "client-values",
    "form-controls",
    "image-sizes",
    "loading-skeletons",
    "uuid-segments",
    "notice-codes",
    "scroll-preservation",
    "bundle-reach",
    "shopReadMemo",
    "shopReadInAction",
    "critical-text",
    "source-reading-tests",
  ],
  db: [
    "buddyTeamWrite",
    "cardWrite",
    "demoIdentity",
    "deskLinesStayStaff",
    "deskTableReader",
    "digestBlindSession",
    "interestBoundary",
    "eventScope",
    "markOrder",
    "personInsert",
    "removedRowsRead",
    "schemaClock",
    "seatLock",
    "seatStatus",
    "shopIssuedOneDoor",
    "unfilteredTable",
    "waiverWrite",
    "db-concurrency",
    "floating-promises",
    "timeIdOrder",
    "timeLastOrder",
    "statedPick",
    "pagedOffset",
    "leaseColumn",
    "bookingLinkDoor",
    "db-mocks",
    "migrations",
    "migration-graph",
    "search-expressions",
  ],
  domain: [
    "importFreeLeaf",
    "adviceNeverGates",
    "clock",
    "cookieScope",
    "departureOffset",
    "integrationDrain",
    "intlCache",
    "minorUnits",
    "personDelete",
    "selfContained",
    "shopCurrencyWrite",
    "orderStatusWrite",
    "stripeWordWriter",
    "stripeDoor",
    "cronGate",
    "forgivingNeverList",
    "rawSqlType",
    "queryInLoop",
    "architecture",
    "import-cycles",
    "id-params",
    "type-casts",
    "assist-prompts",
  ],
  i18n: [
    "softDeleteEnUs",
    "softDeleteEsEs",
    "softDeleteKey",
    "softDeleteLocale",
    "vocabulary",
    "icu-plurals",
    "locale",
    "copy",
    "copy-types",
    "words",
    "intl-providers",
    "offline-manifest-bundle",
    "label-maps",
    "raw-messages",
  ],
  e2e: [
    "screenshotMask",
    "testBudget",
    "testRoute",
    "visualFilter",
    "e2e-fixtures",
    "e2e-hygiene",
    "critical-journeys",
    "stories",
    "route-coverage",
  ],
  infra: ["envType", "processEnv", "harnessSwitch", "sentryImports", "env", "node-version"],
  docs: [
    "voice",
    "adrs",
    "human-decisions",
    "design-canvases",
    "docs",
    "glossary",
    "mockup-mirrors",
  ],
  scripts: [
    "trackerDoor",
    "agents",
    "context-budget",
    "action-pins",
    "text",
    "ci-change-detection",
    "closing-keywords",
  ],
  comments: ["comments", "comment-total"],
};

const COMMENT = /^\s*(?:\/\/+|\/\*+|\*+\/?)/;
const SKIPPED = /^\s*(?:$|#!|import\b|export\s.*\bfrom\b|\}\s*from\b|from\b|[\w$]+,$)/;

/**
 * The first sentence of a file's header comment: the first comment block above any code, skipping
 * a shebang and the imports. Markdown bold is kept; an empty string means the file has no header.
 */
export function headerSentence(source) {
  const lines = source.split("\n");
  let i = 0;
  while (i < lines.length && !COMMENT.test(lines[i])) {
    if (!SKIPPED.test(lines[i])) return "";
    i += 1;
  }
  const words = [];
  for (; i < lines.length && COMMENT.test(lines[i]); i += 1) {
    const text = lines[i]
      .replace(COMMENT, "")
      .replace(/\*\/\s*$/, "")
      .trim();
    if (!text && words.length) break;
    if (text) words.push(text);
  }
  const paragraph = words.join(" ");
  return paragraph.match(/^(.+?[.!?]\**)(?:\s|$)/)?.[1] ?? paragraph;
}

/** The ADR ids, human-decision ids and issue numbers a header cites. */
export function citedSources(header) {
  const adrs = [...header.matchAll(/\bADR[- ](\d{4}-[a-z0-9-]+|\d{8}-[a-z0-9-]+)/g)].map(
    (m) => `ADR ${m[1]}`,
  );
  const decisions = [...header.matchAll(/\b(H-\d{8}-[a-z0-9-]+)/g)].map((m) => m[1]);
  const issues = [...header.matchAll(/\bissue #?(\d+)/gi)].map((m) => `#${m[1]}`);
  return [...new Set([...adrs, ...decisions, ...issues])];
}

/** The leading comment block in full, the part `citedSources` reads. */
function headerBlock(source) {
  const lines = source.split("\n");
  let i = 0;
  while (i < lines.length && !COMMENT.test(lines[i]) && SKIPPED.test(lines[i])) i += 1;
  const block = [];
  for (; i < lines.length && COMMENT.test(lines[i]); i += 1) block.push(lines[i]);
  return block.join(" ");
}

/** The rule tests: every file the Vitest `guards` project collects. */
export async function ruleTestFiles(root) {
  // `src/test/projects.ts` is TypeScript that Node strips on import; the "add type: module" notice
  // it prints is noise in every guard's output.
  process.removeAllListeners("warning");
  const { partitionTestFiles } = await import(path.join(root, "src/test/projects.ts"));
  return partitionTestFiles(root).guards;
}

/** One row per rule: `{ id, kind, holder, sentence, sources }`. */
export async function rulesRegistry(root = process.cwd()) {
  const rows = [
    ...GUARDS.map(([id, script]) => ({ id, kind: "guard", holder: `scripts/${script}` })),
    ...(await ruleTestFiles(root)).map((holder) => ({
      id: path.basename(holder).replace(/\.test\.ts$/, ""),
      kind: "rule test",
      holder,
    })),
  ];
  return rows.map((row) => {
    const file = path.join(root, row.holder);
    const source = existsSync(file) ? readFileSync(file, "utf8") : null;
    return {
      ...row,
      exists: source !== null,
      sentence: source === null ? "" : headerSentence(source),
      sources: source === null ? [] : citedSources(headerBlock(source)),
    };
  });
}

/** Where a cited source lives, or null for one that names no file (an issue). */
function sourcePath(source) {
  if (source.startsWith("ADR ")) return `docs/architecture/decisions/${source.slice(4)}.md`;
  if (source.startsWith("H-")) return `docs/product/human-decisions/${source}.md`;
  return null;
}

/** Every row whose holder is missing, unexplained, or cites a decision that does not exist. */
export function registryProblems(rows, root = process.cwd()) {
  const problems = [];
  const ids = new Set();
  for (const row of rows) {
    if (ids.has(row.id)) problems.push(`rules registry: two rows are named "${row.id}"`);
    ids.add(row.id);
    if (!row.exists) {
      problems.push(`rules registry: ${row.id}'s holder ${row.holder} does not exist`);
      continue;
    }
    if (!row.sentence)
      problems.push(
        `rules registry: ${row.holder} has no header comment; open it with the sentence it holds`,
      );
    for (const source of row.sources) {
      const file = sourcePath(source);
      if (file && !existsSync(path.join(root, file)))
        problems.push(`rules registry: ${row.holder} cites ${source}, but ${file} does not exist`);
    }
  }
  return problems;
}

export function guardsWithoutScript(packageScripts, guards = GUARDS) {
  return guards
    .filter(([id, script]) => packageScripts[`check:${id}`] !== `node scripts/${script}`)
    .map(
      ([id, script]) =>
        `package.json: every guard runs alone as \`pnpm check:${id}\`, the name its refusals and held-by-a-machine.md print; add "check:${id}": "node scripts/${script}"`,
    );
}

/** The index as a Markdown table, for `check-repo.mjs --list`. */
export function renderRegistry(rows) {
  const cell = (text) => text.replaceAll("|", "\\|");
  return [
    "| Rule | Kind | Holds | Sources | Holder |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${row.id} | ${row.kind} | ${cell(row.sentence)} | ${row.sources.join(", ") || "none"} | \`${row.holder}\` |`,
    ),
  ].join("\n");
}
