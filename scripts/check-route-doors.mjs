import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";

/** Every handler a `route.ts` under `src/app` exports is made by a named door.
 *
 * @guard route-doors
 * @rule surfaces
 */
const ROOT = process.cwd();
const APP = "src/app";

export const DOORS = {
  cronRoute: "@/features/platform/cron-route",
  staffApiRoute: "@/features/platform/staff-api-route",
  staffShopRoute: "@/features/platform/staff-shop-route",
  staffCallbackRoute: "@/features/platform/staff-callback-route",
  tokenRoute: "@/features/platform/token-route",
  diverRoute: "@/features/platform/diver-route",
  webhookRoute: "@/features/platform/webhook-route",
  webhookHandshakeRoute: "@/features/platform/webhook-route",
  snsWebhookRoute: "@/features/messages/sns-webhook",
  beaconRoute: "@/features/platform/beacon-route",
  appleWalletRoute: "@/features/boarding/wallet-pass",
  publicRoute: "@/features/platform/public-route",
  defineTestRoute: "@/features/platform/e2e-test-routes",
};

export const PUBLIC_HANDLERS = [
  "GET src/app/api/health/route.ts",
  "GET src/app/link-card/route.tsx",
  "GET src/app/llms.txt/route.ts",
  "GET src/app/robots.txt/route.ts",
  "GET src/app/s/[shopSlug]/availability.json/route.ts",
  "GET src/app/s/[shopSlug]/trips/[id]/calendar/route.ts",
];

const METHODS = "GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS";
const EXPORT = /^export\s+(?!type\b|interface\b)[^;]*?(?=[({<;]|$)/gm;
const METHOD = new RegExp(`\\b(?:${METHODS})\\b`, "g");
const MADE = new RegExp(`^export\\s+const\\s+(?:${METHODS})\\s*=\\s*(\\w+)$`);
const LISTED = /^export\s*(?:\*[^;]*|(?:const\s*)?\{[^}]*\})/gm;
const PUBLIC = new RegExp(`^export\\s+const\\s+(${METHODS})\\s*=\\s*publicRoute\\b(.*)`, "s");
const SAYS_WHY = /^\(\{\s*openBecause:\s*"[^"]*\w[^"]*"/;
const NEVER_PUBLIC = /^src\/app\/(?:shop|api\/cron)\//;
const FIX =
  "Open the handler with the door that fits: staffApiRoute, staffShopRoute, diverRoute, tokenRoute, webhookRoute, beaconRoute or cronRoute (src/features/platform/README.md). A route that is open to everyone on purpose says why, publicRoute({ openBecause, run }), and joins PUBLIC_HANDLERS in scripts/check-route-doors.mjs";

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

function publicHandlers(source) {
  return source
    .split(/^(?=export\b)/m)
    .map((statement) => PUBLIC.exec(statement))
    .filter(Boolean)
    .map(([, method, call]) => ({ method, saysWhy: SAYS_WHY.test(call) }));
}

export function publicRouteProblems(sources, listed = PUBLIC_HANDLERS) {
  const problems = [];
  const found = new Set();
  for (const [file, source] of Object.entries(sources)) {
    for (const { method, saysWhy } of publicHandlers(source)) {
      const handler = `${method} ${file}`;
      found.add(handler);
      if (NEVER_PUBLIC.test(file.replace(/\/\([^)/]+\)(?=\/)/g, "")))
        problems.push(
          `${handler}: /shop/** is staff and /api/cron/** is the dispatcher's, never open to everyone. Use a staff door or cronRoute.`,
        );
      else if (!listed.includes(handler))
        problems.push(
          `${handler}: open to everyone and not on the list. Give it a door that checks who is asking, or add it to PUBLIC_HANDLERS in scripts/check-route-doors.mjs and to its test's count.`,
        );
      if (!saysWhy)
        problems.push(
          `${handler}: publicRoute opens with openBecause, a plain string that says why everyone may read it.`,
        );
    }
  }
  for (const handler of listed)
    if (!found.has(handler))
      problems.push(
        `${handler}: listed as open to everyone and is not. Take it off PUBLIC_HANDLERS.`,
      );
  return problems;
}

async function main() {
  const files = await filesUnder(
    APP,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => /^route\.tsx?$/.test(path.basename(relative)),
  );
  const problems = [];
  const sources = {};
  for (const found of files) {
    const file = found.split(path.sep).join("/");
    sources[file] = await readFile(path.join(ROOT, found), "utf8");
    const undoored = handlersWithNoDoor(sources[file]);
    if (undoored.length > 0) problems.push(`${file}: ${undoored.join(", ")} has no door. ${FIX}.`);
  }
  problems.push(...publicRouteProblems(sources));
  if (problems.length > 0) {
    console.error(`route-doors:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`route-doors: ${files.length} route files, every handler made by a named door`);
}

if (import.meta.main) await main();
