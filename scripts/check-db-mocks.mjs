import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

// A test under `src/db` runs on a real database and never mocks a module of `@/db`, by alias or by a relative path: the count of such mocks may only fall.

const ROOT = process.cwd();
const GUARD = "db-mocks";
export const DB_ROOT = "src/db";
const TEST_FILE = /\.test\.(?:ts|tsx)$/;
const MOCK = /\bvi\.(?:mock|doMock)\(\s*["'`]([^"'`]+)["'`]/g;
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

async function countMocks() {
  const files = await filesUnder(
    DB_ROOT,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => TEST_FILE.test(relative),
  );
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
  const { counts: baseline, exists } = await readCounts(ROOT, GUARD);
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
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
  const problems = compareDbMocks(total, baseline[DB_ROOT] ?? 0);
  if (problems.length > 0) {
    console.error(`db-mocks:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`db-mocks: ${total} mocks of @/db under ${DB_ROOT}, none new`);
}

if (import.meta.main) await main();
