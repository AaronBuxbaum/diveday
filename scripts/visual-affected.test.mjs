import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { moduleIndex } from "./symbol-reach.mjs";
import { graph, helpers, report, source } from "./visual-affected.fixtures.mjs";
import {
  expectedCaptureTestIds,
  FULL_SHARDS,
  filterReport,
  lightGrep,
  lightOnly,
  SMOKE,
  selectCaptureFiles,
  selectCaptures,
  shardCount,
  THEME,
} from "./visual-affected.mjs";
import {
  captureSpans,
  changedLines,
  covers,
  HELPER_MODULES,
  literalPaths,
} from "./visual-capture-source.mjs";
import { changedRoutes } from "./visual-diff-reach.mjs";
import { visualSpecs } from "./visual-specs.mjs";

const picked = (changed) => {
  const result = selectCaptures({ changed, graph, report, source, helpers });
  return result.mode === "all" ? result : [...result.lines].map((line) => line.split(" › ").at(-1));
};

describe("what a pull request captures", () => {
  it("a page change captures the captures that visit it, its ancestors' visitors, and the smoke set", () => {
    expect(picked(["src/app/shop/[shopSlug]/gear/page.tsx"])).toEqual([
      "the gear register renders true to the design (light)",
      "the day spine renders true to the design (light)",
      "the walk-in counter renders true to the design (light)",
    ]);
  });

  it("follows a module's importers to the pages that draw it", () => {
    expect(picked(["src/lib/training/courses.ts"])).toEqual([
      "the day spine renders true to the design (light)",
      "the public course page renders true to the design (light)",
      "the walk-in counter renders true to the design (light)",
    ]);
  });

  it("reads a route through the helper a capture calls", () => {
    expect(picked(["src/app/shop/[shopSlug]/schedule/board/page.tsx"])).toContain(
      "a trip's crew renders true to the design (light)",
    );
  });

  it("captures what names no route at all, since nothing says what it visits", () => {
    expect(picked(["docs/agents/verifying.md"])).toEqual([
      "the day spine renders true to the design (light)",
      "the walk-in counter renders true to the design (light)",
    ]);
  });

  it("captures everything a layout change sits above", () => {
    expect(picked(["src/app/shop/[shopSlug]/layout.tsx"])).toEqual([
      "the gear register renders true to the design (light)",
      "the day spine renders true to the design (light)",
      "a trip's crew renders true to the design (light)",
      "the walk-in counter renders true to the design (light)",
    ]);
  });

  it("captures everything when the diff cannot be bounded", () => {
    for (const changed of [
      ["e2e/visual.spec.ts"],
      ["e2e/fixtures.ts"],
      ["src/app/globals.css"],
      ["src/i18n/locales/en-US/diver.json"],
      ["src/db/seed/trips.ts"],
      ["src/db/schema/trips.ts"],
      ["public/marine-life/turtle.jpg"],
      ["package.json"],
      ["next.config.ts"],
      ["scripts/visual-compare.mjs"],
      [".github/workflows/ci.yml"],
      ["src/lib/deleted.ts"],
    ]) {
      expect(picked(changed).mode, changed[0]).toBe("all");
    }
  });

  it("ignores what no capture can see", () => {
    expect(
      picked([
        "docs/x.md",
        ".claude/skills/verify/SKILL.md",
        "infra/lib/infra-stack.ts",
        "src/lib/gear/gear.test.ts",
        "e2e/booking.spec.ts",
        "scripts/verify-push.mjs",
        ".github/workflows/durations-refresh.yml",
        "drizzle/20261014024814_date-request-handled/migration.sql",
        "drizzle/meta/_journal.json",
        "src/db/export/__snapshots__/bundle.shop.snap",
        ".gitignore",
        ".env.example",
        "pnpm-lock.yaml",
        "vercel.json",
        "e2e/fixtures/booking-party.spec.ts",
        "src/lib/orphan.ts",
        ".coderabbit.yaml",
        ".agents/skills/tdd/SKILL.md",
        ".gitattributes",
      ]),
    ).toHaveLength(2);
    // Imported by next.config.ts and src/, so never inert.
    expect(picked(["config/env-registry.mjs"]).mode).toBe("all");
  });
});

describe("route reach shared across visual specs", () => {
  const files = ["e2e/visual-one.spec.ts", "e2e/visual-two.spec.ts"];
  const sources = new Map(
    files.map((file, i) => [
      file,
      `test("capture ${i}", async ({page}) => {\n  await page.goto("/route-${i}");\n});`,
    ]),
  );
  const select = (diff, linesFor = () => new Set([2])) =>
    selectCaptureFiles({
      files,
      report: {
        suites: files.map((file, i) => ({
          file: path.basename(file),
          specs: [{ title: `capture ${i}`, line: 1 }],
          suites: [],
        })),
      },
      diff,
      graph: new Map([["src/app/route-0/page.tsx", new Set()]]),
      readSource: (file) => sources.get(file) ?? "",
      linesFor,
    });

  it("applies each visual spec's edits only to that spec", () => {
    expect([...select({ changed: [files[0]] }).lines]).toEqual(["visual-one.spec.ts › capture 0"]);
    expect([...select({ changed: files }).lines]).toEqual([
      "visual-one.spec.ts › capture 0",
      "visual-two.spec.ts › capture 1",
    ]);
  });

  it("preserves an unbounded fallback after a known locale key", () => {
    const diff = {
      changed: ["src/i18n/locales/en-US/staff/gear.json", "src/lib/deleted.ts"],
      context: {
        sources: new Map(),
        before: () => '{"heading":"old"}',
        after: () => '{"heading":"new"}',
      },
    };
    expect(select(diff)).toEqual({
      mode: "all",
      why: "src/lib/deleted.ts is not in the import graph",
    });
  });

  it("does not retain route reach between separate selections", () => {
    const context = {
      sources: new Map([["src/app/route-0/page.tsx", 't("gear.heading")']]),
      before: () => '{"heading":"old"}',
      after: () => '{"heading":"new"}',
    };
    const diff = { changed: ["src/i18n/locales/en-US/staff/gear.json"], context };
    expect([...select(diff).lines]).toEqual(["visual-one.spec.ts › capture 0"]);
    context.sources.clear();
    expect([...select(diff).lines]).toEqual([]);
  });
});

describe("edits to the visual spec and its helpers", () => {
  const visual = (lines, extra = {}) => {
    const result = selectCaptures({
      changed: ["e2e/visual.spec.ts"],
      graph,
      report,
      source,
      helpers,
      visualLines: new Set(lines),
      ...extra,
    });
    return result.mode === "all"
      ? result
      : [...result.lines].map((line) => line.split(" › ").at(-1));
  };

  it("recaptures a capture whose own lines changed", () => {
    expect(visual([16])).toContain("the public course page renders true to the design (light)");
    expect(visual([16])).not.toContain("the gear register renders true to the design (light)");
  });

  it("recaptures what reads an edited constant, and everything for a line outside them all", () => {
    expect(visual([1])).toContain("the gear register renders true to the design (light)");
    expect(visual([1])).not.toContain("the public course page renders true to the design (light)");
    expect(
      selectCaptures({
        changed: ["e2e/visual.spec.ts"],
        graph,
        report: { suites: [] },
        source: 'import { x } from "./y";\ntest.use({ colorScheme: "dark" });',
        helpers,
        visualLines: new Set([2]),
      }).mode,
    ).toBe("all");
  });

  it.each(HELPER_MODULES)("recaptures what calls an edited helper in %s", (module) => {
    const helpersSource = [
      'import { expect } from "@playwright/test";', // 1
      "", // 2
      "async function openSailedTrip(page: Page) {", // 3
      '  await page.goto("/shop/blue-mantis/schedule/board");', // 4
      "}", // 5
    ].join("\n");
    const picked = (lines) => {
      const result = selectCaptures({
        changed: [module],
        graph,
        report,
        source,
        helpers,
        helperEdits: new Map([[module, { lines: new Set(lines), source: helpersSource }]]),
      });
      return result.mode === "all"
        ? result
        : [...result.lines].map((line) => line.split(" › ").at(-1));
    };
    expect(picked([4])).toContain("a trip's crew renders true to the design (light)");
    expect(picked([4])).not.toContain("the gear register renders true to the design (light)");
    expect(picked([1]).mode).toBe("all");
  });

  it("captures everything when the edited lines were not read, or another file is unbounded", () => {
    expect(picked(["e2e/visual.spec.ts"]).mode).toBe("all");
    expect(picked(["e2e/helpers.ts"]).mode).toBe("all");
    expect(visual([16], { changed: ["e2e/visual.spec.ts", "src/app/globals.css"] }).mode).toBe(
      "all",
    );
  });

  it("reads a diff's changed lines, a deletion marking both neighbours", () => {
    expect([...changedLines("@@ -3,0 +4,2 @@\n@@ -9 +11,0 @@")]).toEqual([4, 5, 11, 12]);
  });

  it("captures light mode only on a pull request, unless it touches a colour token or theme", () => {
    const lines = [
      "visual.spec.ts › light mode › the day spine renders true to the design (light)",
      "visual.spec.ts › dark mode › the day spine renders true to the design (dark)",
      "visual-shop-states.spec.ts › dark mode — the unanswered emergency reference › a note (dark)",
      "visual-audit-x.ts › light mode — sign-in outcomes › email verification renders",
    ];
    expect(lightOnly(lines, ["src/lib/gear/gear.ts"]).lines).toEqual([lines[0], lines[3]]);
    for (const theme of [
      "src/app/globals.css",
      "src/lib/shop-setup/brand.ts",
      "src/components/BrandStyle.tsx",
      "src/app/_brand/colors.ts",
      "postcss.config.mjs",
    ]) {
      expect(THEME.test(theme), theme).toBe(true);
      expect(lightOnly(lines, ["src/lib/gear/gear.ts", theme]).dark).toMatch(theme);
    }
    expect(lightOnly(lines, null).dark).toMatch(/could not be read/);
  });

  it("gives a local run the light-mode captures only, as a --grep", () => {
    expect(
      lightGrep([
        "visual.spec.ts › light mode › the day (light)",
        "visual.spec.ts › dark mode › the day (dark)",
      ]),
    ).toBe(String.raw`(?:the day \(light\))$`);
    expect(lightGrep([])).toBeNull();
  });

  it("includes supplemental light-mode groups in the local selection", () => {
    const grep = lightGrep([
      "visual.spec.ts › light mode — private states › verified account",
      "visual.spec.ts › dark mode — private states › dark account",
      "visual.spec.ts › print › paper pass",
    ]);
    expect(grep).toBe("(?:verified account)$");
  });

  it("reads supplemental test locations from their own source when tracing route changes", () => {
    const registered = {
      suites: [
        {
          title: "visual.spec.ts",
          file: "visual.spec.ts",
          specs: [],
          suites: [
            {
              title: "light mode — supplemental",
              specs: [
                { title: "private gear", file: "visual-audit-staff.ts", line: 2 },
                { title: "private course", file: "visual-audit-staff.ts", line: 5 },
              ],
            },
          ],
        },
      ],
    };
    const module = [
      "export function register(capture) {",
      '  test("private gear", async ({ page }) => {',
      '    await page.goto("/shop/blue-mantis/gear");',
      "  });",
      '  test("private course", async ({ page }) => {',
      '    await page.goto("/s/blue-mantis/courses/open-water");',
      "  });",
      "}",
    ].join("\n");
    const result = selectCaptures({
      changed: ["src/app/shop/[shopSlug]/gear/page.tsx"],
      graph,
      report: registered,
      source: 'import { register } from "./visual-audit-staff";',
      visualSources: new Map([["visual-audit-staff.ts", module]]),
      helpers: new Map(),
    });
    expect(result.mode).toBe("affected");
    expect([...result.lines]).toEqual([
      "visual-audit-staff.ts › light mode — supplemental › private gear",
    ]);
    expect(filterReport(registered, result.lines).suites[0].suites[0].specs).toEqual([
      { title: "private gear", file: "visual-audit-staff.ts", line: 2 },
    ]);
  });
});

describe("the 28 pull requests the test review replayed", () => {
  // Path by path, the reasons left to capture everything are the ones that can move any pixel:
  // the capture's plumbing, its harness, the seed and the schema, the workspace config. Before
  // this, 26 of the 28 captured everything over a migration, an image, a locale bundle, a
  // functional spec, `.gitignore` or a snapshot.
  const recorded = JSON.parse(
    readFileSync(new URL("./visual-affected.fixtures.json", import.meta.url), "utf8"),
  );
  const prs = Object.entries(recorded).filter(([pr]) => !pr.startsWith("_"));

  /** A bundle holding `keys` (dotted, after the namespace), each set to `value`. */
  const bundleOf = (keys, value) => {
    const root = {};
    for (const key of keys) {
      const parts = key.split(".");
      let at = root;
      for (const part of parts.slice(0, -1)) at = at[part] ??= {};
      at[parts.at(-1)] = value;
    }
    return JSON.stringify(root);
  };

  const reasons = new Map();
  for (const [pr, { files, keys = {}, packageJson }] of prs) {
    const before = (file) => {
      if (file === "package.json") return JSON.stringify({ name: "x" });
      return bundleOf(
        (keys[file] ?? []).map((key) => key.replace(/^-/, "")),
        "before",
      );
    };
    const after = (file) => {
      if (file === "package.json") {
        return JSON.stringify(
          packageJson ? { name: "x", dependencies: { next: "1" } } : { name: "x" },
        );
      }
      return bundleOf(
        (keys[file] ?? []).filter((key) => !key.startsWith("-")),
        "after",
      );
    };
    const result = changedRoutes(files, new Map(), {
      before,
      after,
      sources: new Map(),
      modules: moduleIndex(new Map()),
    });
    reasons.set(pr, result.all ?? null);
  }

  it("bounds every one whose only unbounded paths were inert", () => {
    for (const [pr, why] of reasons) {
      if (why === null) continue;
      expect(why, `#${pr}`).toMatch(
        /capture's own plumbing|capture harness|data every capture shows|import graph does not hold|pnpm-workspace\.yaml/,
      );
    }
    expect([...reasons.values()].filter((why) => why === null).length).toBe(18);
  });
});

describe("the pieces", () => {
  it("says why a diff is unbounded", () => {
    expect(changedRoutes(["src/app/globals.css"], graph).all).toMatch(/globals\.css/);
    expect(changedRoutes(["src/app/shop/[shopSlug]/gear/page.tsx"], graph).routes).toEqual([
      { route: "/shop/[shopSlug]/gear", broad: false },
    ]);
  });

  it("matches a literal path to a route and its descendants, never a sibling", () => {
    expect(covers("/shop/blue-mantis", "/shop/[shopSlug]/gear")).toBe(true);
    expect(covers("/shop/blue-mantis/gear", "/shop/[shopSlug]/gear")).toBe(true);
    expect(covers("/shop/${SHOP}/trips/${id}", "/shop/[shopSlug]/trips/[id]")).toBe(true);
    expect(covers("/shop/blue-mantis/divers", "/shop/[shopSlug]/gear")).toBe(false);
    expect(covers("/s/blue-mantis", "/shop/[shopSlug]/gear")).toBe(false);
  });

  it("reads paths from literals, and a bare slash only as a navigation", () => {
    expect([
      ...literalPaths(
        'page.goto("/shop/blue-mantis/trips/" + id); x.split("/"); fetch("/api/test/reset"); page.goto("/")',
      ),
    ]).toEqual(["/shop/blue-mantis/trips", "/"]);
  });

  it("gives every capture the lines up to the next one", () => {
    const spans = captureSpans(report, source.split("\n"));
    expect(spans[0].text).toContain("page.goto(GEAR)");
    expect(spans[0].text).not.toContain('/shop/blue-mantis"');
  });

  it("keeps only the chosen specs, and no empty suite", () => {
    const keep = new Set([
      "visual.spec.ts › light mode › the day spine renders true to the design (light)",
    ]);
    const filtered = filterReport(report, keep);
    expect(filtered.suites[0].suites[0].specs).toHaveLength(1);
    expect(filterReport(report, new Set()).suites).toEqual([]);
  });

  it("lists planned screenshot test IDs and excludes deliberate no-image checks", () => {
    const planned = {
      suites: [
        {
          file: "e2e/visual-staff-today.spec.ts",
          specs: [
            { id: "capture-id", title: "the day spine renders true to the design" },
            {
              id: "touch-check-id",
              title: "grouped departure links have a usable touch target and keyboard focus",
            },
          ],
          suites: [
            {
              file: "e2e/visual-capture-harness.spec.ts",
              specs: [{ id: "harness-id", title: "a pass that never settles is bounded" }],
              suites: [],
            },
            {
              file: "e2e/visual-audit-remaining-expanded.ts",
              specs: [
                {
                  id: "audit-claim-id",
                  title: "the party link disclosure shows the complete claim URL",
                },
              ],
              suites: [],
            },
            {
              file: "e2e/visual-consistency.spec.ts",
              specs: [{ id: "geometry-id", title: "the email correction is a touch target" }],
              suites: [],
            },
            {
              file: "e2e/visual-print-departure-paper.spec.ts",
              specs: [
                { id: "pdf-id", title: "standalone manifest and log repeat visible context" },
              ],
              suites: [],
            },
            {
              file: "e2e/visual-print.spec.ts",
              specs: [
                {
                  id: "print-id",
                  title: "every sheet of an expanded crew rota renders context and warning ink",
                },
              ],
              suites: [],
            },
          ],
        },
      ],
    };
    expect(expectedCaptureTestIds(planned)).toEqual(["capture-id"]);
    expect(() =>
      expectedCaptureTestIds({
        suites: [{ file: "e2e/visual-staff.spec.ts", specs: [{ title: "missing id" }] }],
      }),
    ).toThrow(/no stable Playwright test ID/u);
  });

  it("deals a narrowed set onto as few shards as keep each near a full shard's weight", () => {
    const durations = Object.fromEntries(
      Array.from({ length: 80 }, (_, i) => [`visual.spec.ts › t${i}`, 10_000]),
    );
    const all = Object.keys(durations);
    expect(shardCount(all, durations)).toBe(FULL_SHARDS);
    expect(shardCount(all.slice(0, 10), durations)).toBe(2);
    expect(shardCount(all.slice(0, 1), durations)).toBe(1);
    expect(shardCount(["a", "b"], {})).toBe(2);
  });

  it("names a smoke set the visual specs still have, so a rename cannot empty it silently", () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const spec = visualSpecs(root)
      .map((file) => readFileSync(path.join(root, file), "utf8"))
      .join("\n");
    for (const pattern of SMOKE) {
      const title = pattern.source.replace(/^› /, "").replace(/\\\($/, "(").replace(/\\/g, "");
      expect(spec, title).toContain(title);
    }
  });
});
