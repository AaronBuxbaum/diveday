// source-read-ok: there when the rule was set
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bookingCapabilityPurpose } from "@/db/schema";
import { CAPABILITY_QUERY_PARAMS, CAPABILITY_ROUTE_PREFIXES } from "@/lib/platform/capability-urls";

const APP_DIR = dirname(fileURLToPath(import.meta.url));
const RUNBOOK = join(APP_DIR, "../../docs/engineering/capability-telemetry-runbook.md");
const TOKEN_GROUP = "(token)";

type TokenRoute = { prefix: string; depth: number; folders: string[]; hasPage: boolean };

function tokenRoutesOnDisk(dir = APP_DIR, folders: string[] = []): TokenRoute[] {
  const found: TokenRoute[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const here = join(dir, entry.name);
    if (entry.name === "[token]") {
      const segments = folders.filter((folder) => !/^\(.+\)$/.test(folder));
      found.push({
        prefix: segments[0] ?? "",
        depth: segments.length,
        folders,
        hasPage: existsSync(join(here, "page.tsx")),
      });
      continue;
    }
    found.push(...tokenRoutesOnDisk(here, [...folders, entry.name]));
  }
  return found;
}

function namesAsOwnWord(text: string, member: string): boolean {
  const escaped = member.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^0-9A-Za-z_-])${escaped}($|[^0-9A-Za-z_-])`, "i").test(text);
}

describe("CAPABILITY_ROUTE_PREFIXES", () => {
  const onDisk = tokenRoutesOnDisk();

  it("covers every [token] route directory under src/app", () => {
    expect([...new Set(onDisk.map((r) => r.prefix))].sort()).toEqual(
      [...CAPABILITY_ROUTE_PREFIXES].sort(),
    );
  });

  it("finds every [token] route at a depth the first-segment check can reach", () => {
    expect(onDisk.filter((r) => r.depth !== 1)).toEqual([]);
  });

  it("puts every capability page in the (token) group, under its error boundary", () => {
    expect(existsSync(join(APP_DIR, TOKEN_GROUP, "error.tsx"))).toBe(true);
    expect(onDisk.filter((r) => r.hasPage && r.folders[0] !== TOKEN_GROUP)).toEqual([]);
  });
});

describe("the capability telemetry runbook", () => {
  const runbook = readFileSync(RUNBOOK, "utf8");

  it.each([
    ...CAPABILITY_ROUTE_PREFIXES,
    ...CAPABILITY_QUERY_PARAMS,
    ...bookingCapabilityPurpose.enumValues,
  ])("names %s", (member) => {
    expect(namesAsOwnWord(runbook, member)).toBe(true);
  });

  it.each([
    ["board", "onboarding"],
    ["ready", "already"],
    ["gate", "mitigate"],
    ["confirm", "/confirm-contact/"],
  ])("does not count %s inside %s", (member, text) => {
    expect(namesAsOwnWord(text, member)).toBe(false);
  });
});
