import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { judgeTags } from "./exception-tags.mjs";
import { filesUnder } from "./files-under.mjs";

// A test under `src/db` runs on a real database and never mocks a module of `@/db`, by alias or by a relative path: each such mock is refused unless tagged `db-mock-ok: <why>`. A test anywhere under `src` takes `getDb` from `@/test/harness`; a hand-written mock of `@/db/client` (by alias, by a relative path, or as `vi.mock(import(…))`, in a test or in a helper it imports) is refused unless tagged `db-client-mock-ok: <why>`. The same holds, under `harness-mock-ok:`, for a hand-written mock of the other modules the harness and its client-hook companion `src/test/client-navigation.ts` fake: `next/navigation`, `next/cache`, `next/headers`, `@/features/accounts/session`, `@/db/accounts/auth`, `@/lib/platform/rate-limit`, `@/lib/platform/request-ip`, `@/lib/platform/analytics`, `@/i18n/request`, `next/server`, `@sentry/nextjs` and `@/features/platform/sentry-dsn`. The reader over-counts on purpose: a mention in a comment counts too. The harness loads before a test file's own mocks apply, so at its top level it imports only the runner and its request state; the database, the session and the seed load inside the helpers that need them. The opt-in fake gate, `src/test/fake-session.ts`, owns its own mock of the session module, and the opt-in fake sign-in API, `src/test/fake-sign-in.ts`, its own mock of the auth module; `src/test/fake-rate-limit.ts`, `src/test/fake-request-ip.ts`, `src/test/fake-analytics.ts`, `src/test/fake-i18n-request.ts`, `src/test/fake-next-server.ts` and `src/test/fake-sentry.ts` own the mocks of the rate limiter, the caller address, analytics, the request's locale, `after` and `connection`, and the Sentry SDK and its DSN; all hold to the same rule.
//
// @guard db-mocks
// @rule db

const ROOT = process.cwd();
export const DB_ROOT = "src/db";
const SRC_ROOT = "src";
const HARNESS = "src/test/harness.ts";
const CLIENT_FIX =
  'Import from `@/test/harness`: its getDb resolves to the file\'s `fileScopedShopContext()` database (docs/engineering/testing.md, "The test harness").';
const HARNESS_FIX =
  'Import from `@/test/harness`: it fakes navigation, the cache, the request and the session, and `signInAs`, `requestWith` and `redirectedTo` set and read them; for `useRouter`, `usePathname` and `useSearchParams` import from `@/test/client-navigation`; for the rate limiter, the caller address, analytics, the request locale, `after`/`connection` and Sentry import from `@/test/fake-rate-limit`, `@/test/fake-request-ip`, `@/test/fake-analytics`, `@/test/fake-i18n-request`, `@/test/fake-next-server` and `@/test/fake-sentry` (docs/engineering/testing.md, "The test harness").';
const HARNESS_MODULES = [
  "next/navigation",
  "next/cache",
  "next/headers",
  "features/accounts/session",
  "db/accounts/auth",
  "lib/platform/rate-limit",
  "lib/platform/request-ip",
  "lib/platform/analytics",
  "i18n/request",
  "next/server",
  "@sentry/nextjs",
  "features/platform/sentry-dsn",
];
const STATIC_MOCKS_ONLY = new Set(["@sentry/nextjs", "features/platform/sentry-dsn"]);
const FAKE_SESSION = "src/test/fake-session.ts";
const CLIENT_NAVIGATION = "src/test/client-navigation.ts";
const FAKE_SIGN_IN = "src/test/fake-sign-in.ts";
const FAKE_RATE_LIMIT = "src/test/fake-rate-limit.ts";
const FAKE_REQUEST_IP = "src/test/fake-request-ip.ts";
const FAKE_ANALYTICS = "src/test/fake-analytics.ts";
const FAKE_I18N_REQUEST = "src/test/fake-i18n-request.ts";
const FAKE_NEXT_SERVER = "src/test/fake-next-server.ts";
const FAKE_SENTRY = "src/test/fake-sentry.ts";
const EAGER_IMPORTS_ALLOWED = {
  [HARNESS]: new Set(["vitest", "./harness-state", "./next-headers"]),
  [FAKE_SESSION]: new Set(["vitest", "./harness-state"]),
  [CLIENT_NAVIGATION]: new Set(["vitest"]),
  [FAKE_SIGN_IN]: new Set(["vitest", "./harness-state"]),
  [FAKE_RATE_LIMIT]: new Set(["vitest"]),
  [FAKE_REQUEST_IP]: new Set(["vitest"]),
  [FAKE_ANALYTICS]: new Set(["vitest"]),
  [FAKE_I18N_REQUEST]: new Set(["vitest"]),
  [FAKE_NEXT_SERVER]: new Set(["vitest"]),
  [FAKE_SENTRY]: new Set(["vitest"]),
};
const HARNESS_MODULE_FAKERS = new Set([
  HARNESS,
  FAKE_SESSION,
  CLIENT_NAVIGATION,
  FAKE_SIGN_IN,
  FAKE_RATE_LIMIT,
  FAKE_REQUEST_IP,
  FAKE_ANALYTICS,
  FAKE_I18N_REQUEST,
  FAKE_NEXT_SERVER,
  FAKE_SENTRY,
]);
const EAGER_LOADS = [
  /^import\s+(?!type\s)(?:[^"'`;]*?\sfrom\s+)?["'`]([^"'`]+)["'`]/gm,
  /^export\s+(?!type\s)[^;]*?\bfrom\s+["'`]([^"'`]+)["'`]/gm,
  /\brequire\(\s*["'`]([^"'`]+)["'`]/g,
  /^(?![\s/*]).*?\bimport\(\s*["'`]([^"'`]+)["'`]/gm,
];
const TEST_FILE = /\.test\.(?:ts|tsx)$/;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const MOCK = /\bvi\.(?:mock|doMock)\(\s*(?:import\(\s*)?["'`]([^"'`]+)["'`]/g;
const CLIENT = "src/db/client";
const FIX =
  "Seed the row on the test database (`fileScopedShopContext` in src/test/db.ts) or fake the provider at the edge (src/test/fakes.ts); a mock of @/db hides the query the test exists to run.";

const lineOf = (source, at) => source.slice(0, at).split("\n").length;

export function dbMockLines(source, file = `${DB_ROOT}/test.test.ts`) {
  const lines = [];
  for (const { 1: specifier, index } of source.matchAll(MOCK)) {
    const target = specifier.startsWith(".")
      ? path.posix.join(path.posix.dirname(file), specifier)
      : specifier;
    if (target === "@/db" || target.startsWith("@/db/") || target.startsWith(`${DB_ROOT}/`))
      lines.push(lineOf(source, index));
  }
  return lines;
}

export function harnessEagerImports(source, file = HARNESS) {
  const allowed = EAGER_IMPORTS_ALLOWED[file] ?? new Set();
  const loaded = new Set(
    EAGER_LOADS.flatMap((form) => [...source.matchAll(form)].map(([, specifier]) => specifier)),
  );
  return [...loaded]
    .filter((specifier) => !allowed.has(specifier))
    .map(
      (specifier) =>
        `${file}: imports ${specifier} at its top level (an import, a re-export, a require or an \`import()\` outside a function), which loads before a test file's own mocks apply and costs every file that opts in its load. Import it inside the helper that needs it (\`await import(…)\`), or as \`import type\`.`,
    );
}

export function scannedForHarnessModuleMocks(file) {
  return SOURCE_FILE.test(file) && !HARNESS_MODULE_FAKERS.has(file);
}

export function scannedForClientMocks(file) {
  return SOURCE_FILE.test(file) && file !== HARNESS;
}

function clientTarget(specifier, file) {
  const target = specifier.startsWith(".")
    ? path.posix.join(path.posix.dirname(file), specifier)
    : specifier.replace(/^@\//, `${SRC_ROOT}/`);
  return target.replace(/\.(?:[cm]?[jt]sx?)$/, "").replace(/\/index$/, "");
}

export function clientMockLines(source, file = `${SRC_ROOT}/test.test.ts`) {
  const lines = [];
  for (const { 1: specifier, index } of source.matchAll(MOCK)) {
    const target = clientTarget(specifier, file);
    if (target === CLIENT || target.endsWith("/db/client")) {
      lines.push(lineOf(source, index));
    }
  }
  return lines;
}

const THROWING_FACTORY = /^\s*\)?\s*,\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>\s*\{\s*throw\b/;

export function harnessModuleMockLines(source, file = `${SRC_ROOT}/test.test.ts`) {
  const lines = [];
  for (const match of source.matchAll(MOCK)) {
    const [whole, specifier] = match;
    if (THROWING_FACTORY.test(source.slice(match.index + whole.length))) continue;
    const target = clientTarget(specifier, file);
    const faked = HARNESS_MODULES.find(
      (module) => target === module || target.endsWith(`/${module}`),
    );
    if (faked === undefined) continue;
    if (STATIC_MOCKS_ONLY.has(faked) && whole.startsWith("vi.doMock")) continue;
    lines.push(lineOf(source, match.index));
  }
  return lines;
}

const judged = (file, source, guard, lines, what, fix) =>
  judgeTags({
    file,
    source,
    guard,
    breaches: [...new Set(lines)].map((line) => ({
      line,
      message: `a hand-written mock of ${what}. ${fix}`,
    })),
  });

export function judgeMocks(file, source) {
  const underDb = file.startsWith(`${DB_ROOT}/`) && TEST_FILE.test(file);
  return [
    ...judged(file, source, "db-mock", underDb ? dbMockLines(source, file) : [], "@/db", FIX),
    ...judged(
      file,
      source,
      "db-client-mock",
      scannedForClientMocks(file) ? clientMockLines(source, file) : [],
      "@/db/client",
      CLIENT_FIX,
    ),
    ...judged(
      file,
      source,
      "harness-mock",
      scannedForHarnessModuleMocks(file) ? harnessModuleMockLines(source, file) : [],
      "a module the harness fakes",
      HARNESS_FIX,
    ),
  ];
}

async function main() {
  const files = await filesUnder(
    SRC_ROOT,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => SOURCE_FILE.test(relative),
  );
  const problems = [];
  for (const found of files) {
    const file = found.split(path.sep).join("/");
    problems.push(...judgeMocks(file, await readFile(path.join(ROOT, file), "utf8")));
  }
  for (const file of Object.keys(EAGER_IMPORTS_ALLOWED)) {
    problems.push(...harnessEagerImports(await readFile(path.join(ROOT, file), "utf8"), file));
  }
  if (problems.length > 0) {
    console.error(`db-mocks:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log("db-mocks: every mock of @/db and of a harness module is tagged");
}

if (import.meta.main) await main();
