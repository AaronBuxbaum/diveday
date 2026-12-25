// Which routes an edit reaches, followed name by name through the module index.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { moduleIndex } from "./symbol-reach.mjs";
import { helpers, report, source } from "./visual-affected.fixtures.mjs";
import { diffContext, selectCaptureFiles, selectCaptures } from "./visual-affected.mjs";
import { HELPER_MODULES } from "./visual-capture-source.mjs";
import {
  changedMessageKeys,
  changedRoutes,
  messageConsumers,
  packageJsonReach,
} from "./visual-diff-reach.mjs";

/** A small tree read by name: a page, a layout, a label module, the proxy and the seed. */
const tree = new Map([
  [
    "src/app/shop/[shopSlug]/gear/page.tsx",
    [
      'import { gearTitle } from "@/lib/gear/gear";',
      'import { t } from "@/i18n";',
      "export default function Page() {",
      '  return <h1>{gearTitle()} {t("gear.register.heading")}</h1>;',
      "}",
    ].join("\n"),
  ],
  [
    "src/app/shop/[shopSlug]/layout.tsx",
    [
      'import { chromeLabel } from "@/lib/gear/gear";',
      "export default function Layout() {",
      "  return chromeLabel();",
      "}",
    ].join("\n"),
  ],
  [
    "src/app/s/[shopSlug]/courses/[slug]/page.tsx",
    [
      'import { courseTitle } from "@/lib/training/courses";',
      "export default function Page() {",
      "  return courseTitle();",
      "}",
    ].join("\n"),
  ],
  [
    "src/lib/gear/gear.ts",
    [
      'import { slugify } from "./text";', // 1
      "", // 2
      "export function gearTitle() {", // 3
      '  return slugify("gear");', // 4
      "}", // 5
      "", // 6
      "export function chromeLabel() {", // 7
      '  return "chrome";', // 8
      "}", // 9
    ].join("\n"),
  ],
  ["src/lib/training/courses.ts", 'export function courseTitle() {\n  return "course";\n}'],
  ["src/lib/platform/text.ts", "export function slugify(s) {\n  return s;\n}"],
  ["src/lib/orphan.ts", "export const unused = 1;"],
  ["src/i18n/index.ts", "export function t(key) {\n  return key;\n}"],
  [
    "src/proxy.ts",
    'import { courseTitle } from "@/lib/training/courses";\nexport const x = courseTitle;',
  ],
  [
    "src/db/seed/index.ts",
    [
      'import { slugify } from "@/lib/platform/text";',
      'import { seedRentals } from "./rentals";',
      "export const seed = slugify;",
      "export async function seedDemo(db) {",
      "  await seedRentals(db);",
      "}",
    ].join("\n"),
  ],
  // The data: a schema module behind its barrel, a reader two pages call, a scenario that
  // writes one table and reads another, and the demo action every public page would import.
  [
    "src/db/schema/rentals.ts",
    [
      'import { pgTable } from "drizzle-orm/pg-core";', // 1
      "", // 2
      'export const rentals = pgTable("rentals", {});', // 3
      "", // 4
      'export const sizes = pgTable("sizes", {});', // 5
    ].join("\n"),
  ],
  ["src/db/schema/index.ts", 'export * from "./rentals";'],
  [
    "src/db/rentals.ts",
    'import { rentals } from "./schema";\nexport function listRentals(db) {\n  return db.select().from(rentals);\n}',
  ],
  [
    "src/db/seed/rentals.ts",
    [
      'import { rentals, sizes } from "../schema";', // 1
      "export async function seedRentals(db) {", // 2
      "  await db.insert(rentals).values({});", // 3
      "  return db.select().from(sizes);", // 4
      "}", // 5
    ].join("\n"),
  ],
  [
    "src/app/shop/[shopSlug]/rentals/page.tsx",
    'import { listRentals } from "@/db/rentals";\nexport default function Page() {\n  return listRentals();\n}',
  ],
  [
    "src/app/s/[shopSlug]/rentals/page.tsx",
    'import { listRentals } from "@/db/rentals";\nexport default function Page() {\n  return listRentals();\n}',
  ],
  [
    "src/app/actions/demo.ts",
    'import { seedDemo } from "@/db/seed";\nexport async function mintDemo() {\n  return seedDemo();\n}',
  ],
  [
    "src/app/page.tsx",
    'import { mintDemo } from "./actions/demo";\nexport default function Page() {\n  return mintDemo;\n}',
  ],
]);

const bySymbol = (changed, context = {}) => {
  const modules = moduleIndex(tree);
  const graph = new Map([...tree.keys()].map((file) => [file, new Set()]));
  return changedRoutes(changed, graph, { modules, sources: tree, ...context });
};

describe("production module-index wiring", () => {
  it("selects a known importer through diffContext without constructing a file graph", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "visual-module-index-"));
    try {
      const changedSource = 'export function gearTitle() { return "new gear"; }\n';
      mkdirSync(path.join(root, "src/app/shop/[shopSlug]/gear"), { recursive: true });
      mkdirSync(path.join(root, "src/lib/gear"), { recursive: true });
      writeFileSync(
        path.join(root, "src/app/shop/[shopSlug]/gear/page.tsx"),
        [
          'import { gearTitle } from "@/lib/gear/gear";',
          "export default function Page() { return gearTitle(); }",
        ].join("\n"),
      );
      writeFileSync(path.join(root, "src/lib/gear/gear.ts"), changedSource);
      writeFileSync(path.join(root, "next.config.ts"), "export default {};\n");

      const git = (args) => {
        if (args[0] === "diff" && args[1] === "--name-only") return "src/lib/gear/gear.ts\n";
        if (args[0] === "diff" && args.at(-1) === "src") {
          return [
            "diff --git a/src/lib/gear/gear.ts b/src/lib/gear/gear.ts",
            "--- a/src/lib/gear/gear.ts",
            "+++ b/src/lib/gear/gear.ts",
            "@@ -1 +1 @@",
            '-export function gearTitle() { return "old gear"; }',
            '+export function gearTitle() { return "new gear"; }',
          ].join("\n");
        }
        if (args[0] === "diff" && HELPER_MODULES.includes(args.at(-1))) return "";
        if (args[0] === "show") return 'export function gearTitle() { return "old gear"; }\n';
        throw new Error(`unexpected git args: ${args.join(" ")}`);
      };

      const diff = diffContext({ root, git, forkPoint: "base" });
      const result = selectCaptures({
        ...diff,
        graph: null,
        report,
        source,
        helpers,
      });
      expect(diff.changed).toEqual(["src/lib/gear/gear.ts"]);
      expect(result.mode).toBe("affected");
      expect([...result.lines]).toContain(
        "visual.spec.ts › light mode › the gear register renders true to the design (light)",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("following an edit name by name", () => {
  it("uses module-index membership without a separate graph and keeps deleted and unknown fallbacks", () => {
    const modules = moduleIndex(tree);
    const page = changedRoutes(["src/app/shop/[shopSlug]/gear/page.tsx"], null, {
      modules,
      sources: tree,
    });
    expect(page.routes).toEqual([{ route: "/shop/[shopSlug]/gear", broad: false }]);

    const deleted = changedRoutes(["src/lib/deleted.ts"], null, {
      modules,
      after: () => null,
    });
    expect(deleted).not.toHaveProperty("all");
    expect(deleted).toMatchObject({ routes: [], boundaries: [] });

    const unknown = changedRoutes(["src/lib/unindexed.ts"], null, {
      modules,
      after: () => "export const unknown = true;",
    });
    expect(unknown.all).toMatch(/not in the import graph/);
  });

  it("reaches only the pages that read the function whose lines changed", () => {
    const lines = new Map([["src/lib/gear/gear.ts", new Set([8])]]);
    expect(bySymbol(["src/lib/gear/gear.ts"], { lines }).routes).toEqual([
      { route: "/shop/[shopSlug]", broad: true },
    ]);
    const other = new Map([["src/lib/gear/gear.ts", new Set([4])]]);
    expect(bySymbol(["src/lib/gear/gear.ts"], { lines: other }).routes).toEqual([
      { route: "/shop/[shopSlug]/gear", broad: false },
    ]);
  });

  it("moves nothing for a comment, or for a module no page reads", () => {
    const lines = new Map([["src/lib/gear/gear.ts", new Set([2])]]);
    expect(bySymbol(["src/lib/gear/gear.ts"], { lines }).routes).toEqual([]);
    expect(bySymbol(["src/lib/orphan.ts"]).routes).toEqual([]);
  });

  it("captures everything when an edit reaches the proxy or the seed", () => {
    expect(bySymbol(["src/lib/training/courses.ts"]).all).toMatch(/src\/proxy\.ts/);
    const lines = new Map([["src/lib/platform/text.ts", new Set([2])]]);
    expect(bySymbol(["src/lib/platform/text.ts"], { lines }).all).toMatch(
      /src\/db\/seed\/index\.ts/,
    );
  });

  it("follows a schema edit to the pages that read the table, never through the seed", () => {
    const rentalPages = [
      { route: "/shop/[shopSlug]/rentals", broad: false },
      { route: "/s/[shopSlug]/rentals", broad: false },
    ];
    const table = new Map([["src/db/schema/rentals.ts", new Set([3])]]);
    expect(bySymbol(["src/db/schema/rentals.ts"], { lines: table }).routes).toEqual(rentalPages);
    // `sizes` is read by the scenario only, and nothing reaches a page through a seed module.
    const unread = new Map([["src/db/schema/rentals.ts", new Set([5])]]);
    expect(bySymbol(["src/db/schema/rentals.ts"], { lines: unread }).routes).toEqual([]);
  });

  it("follows a seed scenario's edit to the readers of the tables it writes", () => {
    const write = new Map([["src/db/seed/rentals.ts", new Set([3])]]);
    expect(bySymbol(["src/db/seed/rentals.ts"], { lines: write }).routes).toEqual([
      { route: "/shop/[shopSlug]/rentals", broad: false },
      { route: "/s/[shopSlug]/rentals", broad: false },
    ]);
    // The landing page imports the demo action that runs the seed: not a reader of rentals.
    expect(
      bySymbol(["src/db/seed/rentals.ts"], { lines: write }).routes.map((r) => r.route),
    ).not.toContain("/");
  });

  it("captures everything for the orchestrator, the catalog, or a module the graph lacks", () => {
    const lines = new Map([["src/db/seed/index.ts", new Set([5])]]);
    expect(bySymbol(["src/db/seed/index.ts"], { lines }).all).toMatch(/data every capture shows/);
    expect(bySymbol(["src/db/seed/catalog.ts"]).all).toMatch(/data every capture shows/);
    expect(bySymbol(["src/db/seed/unknown.ts"]).all).toMatch(/import graph does not hold/);
    expect(bySymbol(["src/db/schema/unknown.ts"]).all).toMatch(/import graph does not hold/);
  });

  it("maps a reworded message to the module that names it, and drops a removed one", () => {
    const bundle = (value, extra = {}) =>
      JSON.stringify({ register: { heading: value, ...extra } });
    const file = "src/i18n/locales/en-US/staff/gear.json";
    const reworded = bySymbol([file], {
      before: () => bundle("Gear"),
      after: () => bundle("Your gear"),
    });
    expect(reworded.routes).toEqual([{ route: "/shop/[shopSlug]/gear", broad: false }]);
    const removed = bySymbol([file], {
      before: () => bundle("Gear", { old: "Gone" }),
      after: () => bundle("Gear"),
    });
    expect(removed.routes).toEqual([]);
  });

  it("maps a public asset to the module that names its path, or its folder", () => {
    const sources = new Map([
      ...tree,
      ["src/lib/photos.ts", "export const photo = (slug) => `/marine-life/${slug}.jpg`;"],
      ["src/app/globals.css", ".hero { background: url(/hero/reef.jpg); }"],
    ]);
    expect(bySymbol(["public/marine-life/turtle.jpg"], { sources }).routes).toEqual([]);
    expect(bySymbol(["public/hero/reef.jpg"], { sources }).all).toMatch(/globals\.css/);
  });

  it("reads package.json for what renders", () => {
    const pkg = (fields) => JSON.stringify({ name: "diveday", ...fields });
    expect(
      packageJsonReach(
        pkg({ scripts: { lint: "biome" }, devDependencies: { vitest: "1" } }),
        pkg({ scripts: { lint: "biome check" }, devDependencies: { vitest: "2" } }),
      ),
    ).toBeNull();
    expect(
      packageJsonReach(
        pkg({ devDependencies: { next: "16.0.0" } }),
        pkg({ devDependencies: { next: "16.1.0" } }),
      ),
    ).toMatch(/next/);
    expect(
      packageJsonReach(pkg({ dependencies: { a: "1" } }), pkg({ dependencies: { a: "2" } })),
    ).toMatch(/dependencies/);
    expect(
      packageJsonReach(
        pkg({ scripts: { "e2e:build": "a" } }),
        pkg({ scripts: { "e2e:build": "b" } }),
      ),
    ).toMatch(/e2e:build/);
  });

  it("names a key's readers whether written out, templated or scoped", () => {
    const sources = new Map([
      ["a.ts", 't("shopHome.spine.quietSentence")'],
      ["b.ts", "t(`spine.${kind}`)"],
      ["c.ts", 'useTranslations("shopHome.spine"); t("quietSentence")'],
      ["d.ts", 't("quietSentence")'],
    ]);
    expect([...messageConsumers("shopHome.spine.quietSentence", sources).keys()]).toEqual([
      "a.ts",
      "b.ts",
      "c.ts",
    ]);
    expect(
      changedMessageKeys(
        "src/i18n/locales/en-US/staff/shopHome.json",
        '{"a":{"b":"x","c":"y"}}',
        '{"a":{"b":"z"}}',
      ),
    ).toEqual([
      { key: "shopHome.a.b", removed: false },
      { key: "shopHome.a.c", removed: true },
    ]);
    expect(
      changedMessageKeys("src/i18n/locales/en-US/content/marketing.json", '{"a":"x"}', '{"a":"y"}'),
    ).toEqual([{ key: "marketing.a", removed: false }]);
  });

  it("keeps exact consumer lines for scoped, templated and mixed-quote keys", () => {
    const sources = new Map([
      ["whole.ts", 't("marketing.guides.fareharbor.transferScope.source")'],
      ["mixed.ts", "t(\"fareharbor.transferScope.source')"],
      ["scoped.ts", 'useTranslations("marketing.guides.fareharbor.transferScope");\nt("source")'],
      ["template.ts", "t(`guides.fareharbor.${kind}`)"],
      ["bare.ts", 't("source")'],
    ]);
    expect(
      [...messageConsumers("marketing.guides.fareharbor.transferScope.source", sources)].map(
        ([file, lines]) => [file, [...lines]],
      ),
    ).toEqual([
      ["whole.ts", [1]],
      ["mixed.ts", [1]],
      ["scoped.ts", [1, 2]],
      ["template.ts", [1]],
    ]);
  });

  it("does not test every line of a large module that only names the bare leaf", () => {
    const line = "quietSentence is a bare leaf, not a scoped message key";
    const sources = new Map([["unrelated.ts", Array(2_000).fill(line).join("\n")]]);
    const original = RegExp.prototype.test;
    let lineTests = 0;
    const spy = vi.spyOn(RegExp.prototype, "test").mockImplementation(function (text) {
      if (text === line) lineTests += 1;
      return original.call(this, text);
    });
    let result;
    try {
      result = messageConsumers("shopHome.spine.quietSentence", sources);
    } finally {
      spy.mockRestore();
    }
    expect([...result]).toEqual([]);
    expect(lineTests).toBe(0);
  });

  it("traces a shared changed key once across locales and visual specs", () => {
    const sources = new Map(tree);
    let sourceWalks = 0;
    sources[Symbol.iterator] = function* () {
      sourceWalks += 1;
      yield* Map.prototype[Symbol.iterator].call(this);
    };
    const files = ["e2e/visual-one.spec.ts", "e2e/visual-two.spec.ts"];
    const changed = ["en-US", "es-ES"].map(
      (locale) => `src/i18n/locales/${locale}/staff/gear.json`,
    );
    const result = selectCaptureFiles({
      files,
      report: {
        suites: files.map((file, i) => ({
          file: path.basename(file),
          specs: [{ title: `gear ${i}`, line: 1 }],
          suites: [],
        })),
      },
      diff: {
        changed,
        context: {
          sources,
          modules: moduleIndex(tree),
          before: () => '{"register":{"heading":"Gear"}}',
          after: () => '{"register":{"heading":"Your gear"}}',
        },
      },
      graph: null,
      readSource: () =>
        'test("gear", async ({page}) => {\n await page.goto("/shop/demo/gear");\n await capture(page, "gear");\n});',
      linesFor: () => new Set(),
    });
    expect(result.mode).toBe("affected");
    expect([...result.lines]).toEqual([
      "visual-one.spec.ts › gear 0",
      "visual-two.spec.ts › gear 1",
    ]);
    expect(sourceWalks).toBe(1);
  });
});
