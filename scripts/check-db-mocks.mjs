import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

// A test under `src/db` runs on a real database and never mocks a module of `@/db`, by alias or by a relative path: the count of such mocks may only fall. A test anywhere under `src` takes `getDb` from `@/test/harness`; a hand-written mock of `@/db/client` (by alias, by a relative path, or as `vi.mock(import(…))`, in a test or in a helper it imports) stays only in the files listed, and only falls. The reader over-counts on purpose: a mention in a comment counts too.

const ROOT = process.cwd();
const GUARD = "db-mocks";
const CLIENT_GUARD = "db-client-mocks";
export const DB_ROOT = "src/db";
const SRC_ROOT = "src";
const HARNESS = "src/test/harness.ts";
const CLIENT_FIX =
  'Import from `@/test/harness`: its getDb resolves to the file\'s `fileScopedShopContext()` database (docs/engineering/testing.md, "The test harness").';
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

export function compareClientMocks(counts, allowed) {
  const problems = [];
  for (const [file, count] of Object.entries(counts)) {
    const was = allowed[file] ?? 0;
    if (count > was)
      problems.push(
        `${file}: ${count} hand-written mocks of @/db/client, ${was} allowed. ${CLIENT_FIX}`,
      );
  }
  for (const [file, was] of Object.entries(allowed)) {
    if (file.startsWith("//")) continue;
    if ((counts[file] ?? 0) < was) {
      problems.push(
        `${file}: down to ${counts[file] ?? 0} mocks of @/db/client from ${was} — bank it in this change (\`node scripts/check-db-mocks.mjs --write\`).`,
      );
    }
  }
  return problems;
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

async function countClientMocks() {
  const counts = {};
  const files = await filesUnder(
    SRC_ROOT,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => scannedForClientMocks(relative.split(path.sep).join("/")),
  );
  for (const file of files) {
    const posix = file.split(path.sep).join("/");
    const count = clientMockCount(await readFile(path.join(ROOT, file), "utf8"), posix);
    if (count > 0) counts[posix] = count;
  }
  return counts;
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
  const clientCounts = await countClientMocks();
  const { counts: baseline, exists } = await readCounts(ROOT, GUARD);
  const client = await readCounts(ROOT, CLIENT_GUARD);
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
  ];
  if (problems.length > 0) {
    console.error(`db-mocks:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `db-mocks: ${total} mocks of @/db under ${DB_ROOT}, ${Object.keys(clientCounts).length} files still mock @/db/client, none new`,
  );
}

if (import.meta.main) await main();
