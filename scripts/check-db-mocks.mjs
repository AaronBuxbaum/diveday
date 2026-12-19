import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

// A test under `src/db` runs on a real database and never mocks a module of `@/db`, by alias or by a relative path: the count of such mocks may only fall. A test anywhere under `src` takes `getDb` from `@/test/harness`; a hand-written mock of `@/db/client` (by alias, by a relative path, or as `vi.mock(import(…))`, in a test or in a helper it imports) stays only in the files listed, and only falls. The same holds, on a second list, for a hand-written mock of the other modules the harness and its client-hook companion `src/test/client-navigation.ts` fake: `next/navigation`, `next/cache`, `next/headers`, `@/features/accounts/session`, `@/db/accounts/auth`, `@/lib/platform/rate-limit`, `@/lib/platform/request-ip`, `@/lib/platform/analytics`, `@/i18n/request`, `next/server`, `@sentry/nextjs` and `@/features/platform/sentry-dsn`. The reader over-counts on purpose: a mention in a comment counts too. The harness loads before a test file's own mocks apply, so at its top level it imports only the runner and its request state; the database, the session and the seed load inside the helpers that need them. The opt-in fake gate, `src/test/fake-session.ts`, owns its own mock of the session module, and the opt-in fake sign-in API, `src/test/fake-sign-in.ts`, its own mock of the auth module; `src/test/fake-rate-limit.ts`, `src/test/fake-request-ip.ts`, `src/test/fake-analytics.ts`, `src/test/fake-i18n-request.ts`, `src/test/fake-next-server.ts` and `src/test/fake-sentry.ts` own the mocks of the rate limiter, the caller address, analytics, the request's locale, `after` and `connection`, and the Sentry SDK and its DSN; all hold to the same rule.

const ROOT = process.cwd();
const GUARD = "db-mocks";
const CLIENT_GUARD = "db-client-mocks";
const HARNESS_GUARD = "harness-module-mocks";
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

export function dbMockCount(source, file = `${DB_ROOT}/test.test.ts`) {
  let count = 0;
  for (const [, specifier] of source.matchAll(MOCK)) {
    const target = specifier.startsWith(".")
      ? path.posix.join(path.posix.dirname(file), specifier)
      : specifier;
    if (target === "@/db" || target.startsWith("@/db/") || target.startsWith(`${DB_ROOT}/`))
      count += 1;
  }
  return count;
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

export function clientMockCount(source, file = `${SRC_ROOT}/test.test.ts`) {
  let count = 0;
  for (const [, specifier] of source.matchAll(MOCK)) {
    const target = clientTarget(specifier, file);
    if (target === CLIENT || target.endsWith("/db/client")) count += 1;
  }
  return count;
}

const THROWING_FACTORY = /^\s*\)?\s*,\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>\s*\{\s*throw\b/;

export function harnessModuleMockCount(source, file = `${SRC_ROOT}/test.test.ts`) {
  let count = 0;
  for (const match of source.matchAll(MOCK)) {
    const [whole, specifier] = match;
    if (THROWING_FACTORY.test(source.slice(match.index + whole.length))) continue;
    const target = clientTarget(specifier, file);
    const faked = HARNESS_MODULES.find(
      (module) => target === module || target.endsWith(`/${module}`),
    );
    if (faked === undefined) continue;
    if (STATIC_MOCKS_ONLY.has(faked) && whole.startsWith("vi.doMock")) continue;
    count += 1;
  }
  return count;
}

function compareMockCounts(counts, allowed, what, fix) {
  const problems = [];
  for (const [file, count] of Object.entries(counts)) {
    const was = allowed[file] ?? 0;
    if (count > was)
      problems.push(`${file}: ${count} hand-written mocks of ${what}, ${was} allowed. ${fix}`);
  }
  for (const [file, was] of Object.entries(allowed)) {
    if (file.startsWith("//")) continue;
    if ((counts[file] ?? 0) < was) {
      problems.push(
        `${file}: down to ${counts[file] ?? 0} mocks of ${what} from ${was} — bank it in this change (\`node scripts/check-db-mocks.mjs --write\`).`,
      );
    }
  }
  return problems;
}

export function compareClientMocks(counts, allowed) {
  return compareMockCounts(counts, allowed, "@/db/client", CLIENT_FIX);
}

export function compareHarnessModuleMocks(counts, allowed) {
  return compareMockCounts(counts, allowed, "a module the harness fakes", HARNESS_FIX);
}

export function compareDbMocks(total, allowed) {
  if (total > allowed)
    return [`${DB_ROOT}: ${total} mocks of @/db in its tests, ${allowed} allowed. ${FIX}`];
  if (total < allowed) {
    return [
      `${DB_ROOT}: down to ${total} mocks of @/db from ${allowed} — bank it in this change (\`node scripts/check-db-mocks.mjs --write\`).`,
    ];
  }
  return [];
}

async function testFilesUnder(root) {
  return filesUnder(
    root,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => TEST_FILE.test(relative),
  );
}

async function countSourceMocks() {
  const client = {};
  const harness = {};
  const files = await filesUnder(
    SRC_ROOT,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => scannedForClientMocks(relative.split(path.sep).join("/")),
  );
  for (const file of files) {
    const posix = file.split(path.sep).join("/");
    const source = await readFile(path.join(ROOT, file), "utf8");
    const clientCount = clientMockCount(source, posix);
    if (clientCount > 0) client[posix] = clientCount;
    const harnessCount = scannedForHarnessModuleMocks(posix)
      ? harnessModuleMockCount(source, posix)
      : 0;
    if (harnessCount > 0) harness[posix] = harnessCount;
  }
  return { client, harness };
}

async function countMocks() {
  const files = await testFilesUnder(DB_ROOT);
  let total = 0;
  for (const file of files)
    total += dbMockCount(
      await readFile(path.join(ROOT, file), "utf8"),
      file.split(path.sep).join("/"),
    );
  return total;
}

async function main() {
  const total = await countMocks();
  const { client: clientCounts, harness: harnessCounts } = await countSourceMocks();
  const { counts: baseline, exists } = await readCounts(ROOT, GUARD);
  const client = await readCounts(ROOT, CLIENT_GUARD);
  const harness = await readCounts(ROOT, HARNESS_GUARD);
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    const clientExit = await bankCounts({
      root: ROOT,
      guard: CLIENT_GUARD,
      script: "check-db-mocks",
      counts: clientCounts,
      allowed: client.counts,
      exists: client.exists,
      note: "Hand-written mocks of @/db/client per file under src (tests and their helpers); the harness owns the fake. Written by `node scripts/check-db-mocks.mjs --write`. Each number may only go down — see scripts/check-db-mocks.mjs.",
      refusal: CLIENT_FIX,
      absorb,
      summary: (files, sum) => `${sum} mocks of @/db/client in ${files} files`,
    });
    if (clientExit !== 0) process.exit(clientExit);
    const harnessExit = await bankCounts({
      root: ROOT,
      guard: HARNESS_GUARD,
      script: "check-db-mocks",
      counts: harnessCounts,
      allowed: harness.counts,
      exists: harness.exists,
      note: "Hand-written mocks of next/navigation, next/cache, next/headers, @/features/accounts/session, @/db/accounts/auth, @/lib/platform/rate-limit, @/lib/platform/request-ip, @/lib/platform/analytics, @/i18n/request, next/server, @sentry/nextjs and @/features/platform/sentry-dsn per file under src (tests and their helpers); the harness owns those fakes. Written by `node scripts/check-db-mocks.mjs --write`. Each number may only go down — see scripts/check-db-mocks.mjs.",
      refusal: HARNESS_FIX,
      absorb,
      summary: (files, sum) => `${sum} mocks of harness modules in ${files} files`,
    });
    if (harnessExit !== 0) process.exit(harnessExit);
    process.exit(
      await bankCounts({
        root: ROOT,
        guard: GUARD,
        counts: total > 0 ? { [DB_ROOT]: total } : {},
        allowed: baseline,
        exists,
        note: "Mocks of an @/db module in the tests under src/db. Written by `node scripts/check-db-mocks.mjs --write`. The number may only go down — see scripts/check-db-mocks.mjs.",
        refusal: FIX,
        absorb,
        summary: () => `${total} mocks of @/db under ${DB_ROOT}`,
      }),
    );
  }
  const problems = [
    ...compareDbMocks(total, baseline[DB_ROOT] ?? 0),
    ...compareClientMocks(clientCounts, client.counts),
    ...compareHarnessModuleMocks(harnessCounts, harness.counts),
    ...(
      await Promise.all(
        Object.keys(EAGER_IMPORTS_ALLOWED).map(async (file) =>
          harnessEagerImports(await readFile(path.join(ROOT, file), "utf8"), file),
        ),
      )
    ).flat(),
  ];
  if (problems.length > 0) {
    console.error(`db-mocks:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `db-mocks: ${total} mocks of @/db under ${DB_ROOT}, ${Object.keys(clientCounts).length} files still mock @/db/client, ${Object.keys(harnessCounts).length} still mock a harness module, none new`,
  );
}

if (import.meta.main) await main();
