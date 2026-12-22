import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";

/** Every handler a `route.ts` under `src/app` exports is made by a named door. */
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

const METHODS = "GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS";
const EXPORT = /^export\s+(?!type\b|interface\b)[^;]*?(?=[({<;]|$)/gm;
const METHOD = new RegExp(`\\b(?:${METHODS})\\b`, "g");
const MADE = new RegExp(`^export\\s+const\\s+(?:${METHODS})\\s*=\\s*(\\w+)$`);
const LISTED = /^export\s*(?:\*[^;]*|(?:const\s*)?\{[^}]*\})/gm;
const FIX =
  "Open the handler with the door that fits: staffApiRoute, staffShopRoute, diverRoute, tokenRoute, webhookRoute, beaconRoute or cronRoute (src/features/platform/README.md). A route that is open to everyone on purpose says why: publicRoute({ openBecause, run })";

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

async function main() {
  const files = await filesUnder(
    APP,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => /^route\.tsx?$/.test(path.basename(relative)),
  );
  const problems = [];
  for (const file of files) {
    const undoored = handlersWithNoDoor(await readFile(path.join(ROOT, file), "utf8"));
    if (undoored.length > 0)
      problems.push(
        `${file.split(path.sep).join("/")}: ${undoored.join(", ")} has no door. ${FIX}.`,
      );
  }
  if (problems.length > 0) {
    console.error(`route-doors:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`route-doors: ${files.length} route files, every handler made by a named door`);
}

if (import.meta.main) await main();
