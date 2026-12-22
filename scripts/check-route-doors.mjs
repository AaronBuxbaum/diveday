import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

/** Every handler a `route.ts` under `src/app` exports is made by a named door, or is banked as one that has none. */
const ROOT = process.cwd();
const GUARD = "route-doors";
const APP = "src/app";

export const DOORS = {
  cronRoute: "@/features/platform/cron-route",
  staffApiRoute: "@/features/platform/staff-api-route",
  staffShopRoute: "@/features/platform/staff-shop-route",
  staffCallbackRoute: "@/features/platform/staff-callback-route",
  tokenRoute: "@/features/platform/token-route",
  webhookRoute: "@/features/platform/webhook-route",
  snsWebhookRoute: "@/features/messages/sns-webhook",
  beaconRoute: "@/features/platform/beacon-route",
  appleWalletRoute: "@/features/boarding/wallet-pass",
  defineTestRoute: "@/features/platform/e2e-test-routes",
};

const METHODS = "GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS";
const EXPORT = /^export\s+(?!type\b|interface\b)[^;]*?(?=[({<;]|$)/gm;
const METHOD = new RegExp(`\\b(?:${METHODS})\\b`, "g");
const MADE = new RegExp(`^export\\s+const\\s+(?:${METHODS})\\s*=\\s*(\\w+)$`);
const LISTED = /^export\s*(?:\*[^;]*|(?:const\s*)?\{[^}]*\})/gm;
const FIX =
  "Open the handler with the door that fits: staffApiRoute, staffShopRoute, tokenRoute, webhookRoute, beaconRoute or cronRoute (src/features/platform/README.md). A route that is open to everyone on purpose is banked with --absorb and its reason";

function importsDoor(source, name) {
  const module = DOORS[name];
  if (!module) return false;
  return [...source.matchAll(/^import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/gm)].some(
    ([, names, from]) => from === module && names.split(",").some((each) => each.trim() === name),
  );
}

export function handlersWithNoDoor(source) {
  const undoored = [];
  for (const [statement] of source.matchAll(EXPORT)) {
    const [method] = statement.match(METHOD) ?? [];
    if (!method) continue;
    const made = MADE.exec(statement.trim())?.[1];
    if (!made || !importsDoor(source, made)) undoored.push(method);
  }
  for (const [list] of source.matchAll(LISTED))
    undoored.push(...(list.includes("*") ? ["*"] : (list.match(METHOD) ?? [])));
  return undoored;
}

export function compareDoors(counts, allowed) {
  return Object.entries(counts)
    .filter(([file, count]) => count > (allowed[file] ?? 0))
    .map(
      ([file, count]) =>
        `${file}: ${count} handler(s) with no door, ${allowed[file] ?? 0} banked. ${FIX}.`,
    );
}

async function countAll() {
  const files = await filesUnder(
    APP,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => /^route\.tsx?$/.test(path.basename(relative)),
  );
  const counts = {};
  for (const found of files) {
    const count = handlersWithNoDoor(await readFile(path.join(ROOT, found), "utf8")).length;
    if (count > 0) counts[found.split(path.sep).join("/")] = count;
  }
  return { counts, routes: files.length };
}

async function main() {
  const { counts, routes } = await countAll();
  const { counts: allowed, exists } = await readCounts(ROOT, GUARD);
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    process.exit(
      await bankCounts({
        root: ROOT,
        guard: GUARD,
        counts,
        allowed,
        exists,
        note: "Exported handlers no named door made, per route file under src/app. Written by `node scripts/check-route-doors.mjs --write`. The list may only shrink; see scripts/check-route-doors.mjs.",
        refusal: FIX,
        absorb,
        summary: (files, total) => `${total} handlers in ${files} route files name no door`,
      }),
    );
  }
  const problems = compareDoors(counts, allowed);
  const paid = Object.entries(allowed).filter(([file, count]) => (counts[file] ?? 0) < count);
  problems.push(
    ...paid.map(
      ([file]) =>
        `${file}: banked with no door and has one now. Bank it: node scripts/check-route-doors.mjs --write.`,
    ),
  );
  if (problems.length > 0) {
    console.error(`route-doors:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `route-doors: ${routes} route files, ${Object.keys(counts).length} banked with no named door`,
  );
}

if (import.meta.main) await main();
