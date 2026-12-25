import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CAPABILITY_ROUTE_PREFIXES } from "@/lib/platform/capability-urls";
import { text } from "@/test/narrow";
import { securityHeaderRules } from "./security-headers";

const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "app");

/** A route group `(name)` or private `_folder` contributes no URL segment. */
function isUrllessFolder(name: string): boolean {
  return (name.startsWith("(") && name.endsWith(")")) || name.startsWith("_");
}

/** Every `[token]` route directory by first segment: the pages whose URL is a bearer credential. */
function tokenRouteDirectories(dir = APP_DIR, trail: string[] = []): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "[token]") {
      const prefix = trail[0];
      if (prefix) found.push(prefix);
      continue;
    }
    const next = isUrllessFolder(entry.name) ? trail : [...trail, entry.name];
    found.push(...tokenRouteDirectories(join(dir, entry.name), next));
  }
  return found;
}

/** Every routable path below a `[token]` segment, which the walk above stops before. */
function routesNestedUnderToken(
  dir = APP_DIR,
  trail: string[] = [],
  belowToken = false,
): { prefix: string; rest: string[] }[] {
  const found: { prefix: string; rest: string[] }[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = join(dir, entry.name);
    if (!entry.isDirectory()) {
      // Only a `page`/`route` module makes a directory addressable.
      if (belowToken && /^(page|route)\.tsx?$/.test(entry.name) && trail.length > 1) {
        found.push({ prefix: text(trail[0]), rest: trail.slice(1) });
      }
      continue;
    }
    if (entry.name === "[token]" && !belowToken) {
      found.push(...routesNestedUnderToken(child, trail, true));
      continue;
    }
    if (entry.name.startsWith("_")) continue;
    const next = isUrllessFolder(entry.name) ? trail : [...trail, entry.name];
    found.push(...routesNestedUnderToken(child, next, belowToken));
  }
  return found;
}

describe("securityHeaderRules (specialist-optimization-audit-20260731.md §5)", () => {
  it("applies the baseline set to every route", () => {
    const rules = securityHeaderRules(CAPABILITY_ROUTE_PREFIXES);
    const catchAll = rules.find((rule) => rule.source === "/:path*");
    expect(catchAll).toBeDefined();
    const keys = catchAll?.headers.map((h) => h.key).sort();
    expect(keys).toEqual([
      "Permissions-Policy",
      "Referrer-Policy",
      "Strict-Transport-Security",
      "X-Content-Type-Options",
    ]);
    expect(catchAll?.headers.find((h) => h.key === "Strict-Transport-Security")?.value).toBe(
      "max-age=63072000; includeSubDomains; preload",
    );
    expect(catchAll?.headers.find((h) => h.key === "X-Content-Type-Options")?.value).toBe(
      "nosniff",
    );
    expect(catchAll?.headers.find((h) => h.key === "Permissions-Policy")?.value).toBe(
      "camera=(), microphone=(), geolocation=()",
    );
    expect(catchAll?.headers.find((h) => h.key === "Referrer-Policy")?.value).toBe(
      "strict-origin-when-cross-origin",
    );
  });

  it("tightens Referrer-Policy to no-referrer only on bearer-token routes", () => {
    const rules = securityHeaderRules(CAPABILITY_ROUTE_PREFIXES);
    // From the filesystem: a second hard-coded list cannot notice that the first one is short.
    // One prefix can appear at two places on disk; the rule set holds one entry per prefix.
    const tokenSources = [...new Set(tokenRouteDirectories())].map(
      (prefix) => `/${prefix}/:token/:rest*`,
    );
    for (const source of tokenSources) {
      const rule = rules.find((r) => r.source === source);
      expect(rule, `expected a header rule for ${source}`).toBeDefined();
      expect(rule?.headers).toEqual([{ key: "Referrer-Policy", value: "no-referrer" }]);
    }
    // One wildcard source per prefix plus the catch-all baseline.
    expect(rules).toHaveLength(1 + tokenSources.length);
  });

  it("covers a route nested below the token segment, at any depth", () => {
    const rules = securityHeaderRules(CAPABILITY_ROUTE_PREFIXES);
    const nested = routesNestedUnderToken();
    // Pins that the walk finds something, so a broken walk cannot pass vacuously.
    expect(nested).toContainEqual({ prefix: "unsubscribe", rest: ["one-click"] });

    for (const { prefix } of nested) {
      const deep = rules.find((r) => r.source === `/${prefix}/:token/:rest*`);
      expect(
        deep,
        `a routable path exists below /${prefix}/[token], so it needs a :rest* rule`,
      ).toBeDefined();
      expect(deep?.headers).toEqual([{ key: "Referrer-Policy", value: "no-referrer" }]);
    }
  });
});
