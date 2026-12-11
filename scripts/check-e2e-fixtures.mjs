import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/**
 * The e2e harness holds three invariants: a page a spec opens itself is Activity-safe, a test
 * route that reaches a shop is demo-gated, and every test route a caller names exists.
 *
 * One Activity-safety invariant for `e2e/*.spec.ts` (docs/engineering/testing.md,
 * the e2e-and-visual skill, ADR 20260801-cache-components-e2e-activity-migration); the other,
 * that a spec imports `test`/`expect` from `./fixtures`, is Biome's `noRestrictedImports`:
 *
 * 1. A second actor's `Page` opened via `browser.newContext()`/
 *    `context.newPage()` is a separate `Page` instance the fixture never
 *    touches, so it must be wrapped in `makeActivitySafe(...)` (also exported
 *    from `./fixtures`) at the point it's created — otherwise that page's
 *    locators silently lose the same patch.
 *
 * And one for the harness's server-side half (every handler there is a
 * `defineTestRoute`, which the `testRoute` lint rule holds and
 * `src/app/api/test/seed-routes.test.ts` proves refuses first):
 *
 * 2. Every file under `src/app/api/test/**` that reaches a shop — resolves one
 *    by slug, takes a `shopSlug`, or reads or writes `shops` — must call
 *    `requireDemoTenant(` (`src/features/platform/e2e-test-routes/rules.ts`, issue #2751), or be
 *    in `SHOP_READERS_BY_DESIGN` with the reason it is safe without. A route
 *    that resolved a caller's slug and wrote to it with no demo check was
 *    seven routes deep before this existed (security review, 2026-11-02).
 *
 * And one for the one test door, which every spec reaches state through as
 * `POST /api/test/shop { facts }` (fact names are typed: `FactRequest`):
 *
 * 3. Every `/api/test/<path>` the e2e fleet or the day simulation names must be
 *    a route that exists. A folded route that a spec still calls answers 404,
 *    which `seedFacts` and most callers read as a refusal only at run time.
 */

const ROOT = process.cwd();
const E2E_DIR = "e2e";
// A `const x = await y.newPage()` not immediately wrapped in
// `makeActivitySafe(...)`. Deliberately narrow (declaration-site only) rather
// than trying to prove every subsequent use is safe — a false negative here
// just means a spec discovers the gap the way Phase 2 did, empirically; a
// false positive would block an unrelated change for no reason.
const unwrappedNewPagePattern = /=\s*await\s+(?!makeActivitySafe\()[\w.]+\.newPage\(\)/;

const TEST_ROUTE_DIR = "src/app/api/test";
/**
 * Files that reach a shop without `requireDemoTenant`, each with why that is
 * safe. Anything else that reaches a shop is a fixture writing to whatever
 * tenant it was handed.
 */
export const SHOP_READERS_BY_DESIGN = new Map([
  [
    "src/app/api/test/reset/route.ts",
    "resolves only the canonical DEMO_SHOP_SLUG and restores it only when it is a demo; a caller names no shop",
  ],
]);
/** A shop lookup, a caller's shop slug, or the `shops` table itself. */
const shopReachPattern = /getShopBySlug\(|\bshopSlug\b|\bshops\b/;
const demoGateCallPattern = /\brequireDemoTenant\s*\(/;

/** Files that reach a shop with no demo gate and no written reason. */
export function shopReadersWithoutDemoGate(files) {
  return files
    .filter(({ path: file }) => !/\.test\.[cm]?[jt]sx?$/.test(file))
    .filter(({ contents }) => shopReachPattern.test(contents))
    .filter(({ contents }) => !demoGateCallPattern.test(contents))
    .filter(({ path: file }) => !SHOP_READERS_BY_DESIGN.has(file))
    .map(({ path: file }) => file)
    .sort();
}

async function checkTestRouteGuards() {
  let entries;
  try {
    entries = await readdir(path.join(ROOT, TEST_ROUTE_DIR), { recursive: true });
  } catch (error) {
    if (error?.code === "ENOENT") return { count: 0, problems: [] };
    throw error;
  }
  const sources = [];
  for (const entry of entries.filter((name) => /\.tsx?$/.test(name)).sort()) {
    const relativePath = path.join(TEST_ROUTE_DIR, entry);
    sources.push({
      path: relativePath,
      contents: await readFile(path.join(ROOT, relativePath), "utf8"),
    });
  }
  const problems = shopReadersWithoutDemoGate(sources).map(
    (file) =>
      `${file}: reaches a shop without requireDemoTenant(request, findShop) — gate it, or add it to SHOP_READERS_BY_DESIGN with the reason it is safe`,
  );
  return { count: entries.filter((entry) => entry.endsWith("route.ts")).length, problems };
}

/** The callers that name test routes and facts: the fleet and the day simulation. */
const CALLER_DIRS = ["e2e", "scripts/simulate-day"];

/** `/api/test/<path>` in a caller, up to its query string or closing quote. */
const testRoutePattern = /\/api\/test\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)/g;

/** Each test route a caller names, as its path under `api/test`. */
export function namedTestRoutes(contents) {
  return [...new Set([...contents.matchAll(testRoutePattern)].map((match) => match[1]))];
}

async function callerFiles() {
  const files = [];
  for (const dir of CALLER_DIRS) {
    let entries;
    try {
      entries = await readdir(path.join(ROOT, dir), { recursive: true });
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries.filter((name) => /\.(?:[cm]?[jt]s)$/.test(name)).sort()) {
      const relativePath = path.join(dir, entry);
      files.push({
        path: relativePath,
        contents: await readFile(path.join(ROOT, relativePath), "utf8"),
      });
    }
  }
  return files;
}

async function exists(relativePath) {
  try {
    await readFile(path.join(ROOT, relativePath));
    return true;
  } catch {
    return false;
  }
}

async function checkTestDoorCallers() {
  const problems = [];
  for (const file of await callerFiles()) {
    for (const route of namedTestRoutes(file.contents)) {
      if (!(await exists(path.join(TEST_ROUTE_DIR, route, "route.ts")))) {
        problems.push(`${file.path}: calls /api/test/${route}, which is no route`);
      }
    }
  }
  return { problems };
}

async function main() {
  const testRoutes = await checkTestRouteGuards();
  const door = await checkTestDoorCallers();
  testRoutes.problems.push(...door.problems);

  const absoluteDir = path.join(ROOT, E2E_DIR);
  let entries = [];
  try {
    entries = await readdir(absoluteDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") {
      console.log("check:e2e-fixtures: no e2e/ directory, no specs to check");
    } else {
      throw error;
    }
  }

  const specFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".spec.ts"))
    .map((entry) => path.join(E2E_DIR, entry.name));

  const unwrappedPages = [];
  for (const relativePath of specFiles) {
    const contents = await readFile(path.join(ROOT, relativePath), "utf8");
    if (unwrappedNewPagePattern.test(contents)) unwrappedPages.push(relativePath);
  }

  if (unwrappedPages.length > 0 || testRoutes.problems.length > 0) {
    if (unwrappedPages.length > 0) {
      console.error("check:e2e-fixtures: spec(s) call .newPage() without makeActivitySafe(...):");
      for (const file of unwrappedPages) console.error(`  - ${file}`);
      console.error(
        'Wrap it: const p = makeActivitySafe(await ctx.newPage()); (import from "./fixtures").',
      );
    }
    if (testRoutes.problems.length > 0) {
      console.error("check:e2e-fixtures: /api/test route problem(s):");
      for (const problem of testRoutes.problems) console.error(`  - ${problem}`);
      console.error(
        "Gate a shop reader with requireDemoTenant, and call only a route under src/app/api/test.",
      );
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    `check:e2e-fixtures: ok — ${specFiles.length} spec files wrap every new page, ` +
      `${testRoutes.count} /api/test route files demo-gated, every named test route exists`,
  );
}

// Importable for its own test without running the whole sweep.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
