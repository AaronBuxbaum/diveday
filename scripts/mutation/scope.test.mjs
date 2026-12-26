import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyScope, scopeFiles } from "./scope.mjs";
import {
  buildTestIndex,
  HUB_TEST_LIMIT,
  resolveSpecifier,
  runtimeSpecifiers,
} from "./select-tests.mjs";

const ROOT = path.join(import.meta.dirname, "..", "..");

describe("classifyScope", () => {
  it("names money files", () => {
    for (const file of [
      "src/lib/money/payments/settlement.ts",
      "src/lib/money/billing/standing.ts",
      "src/features/money/owed.ts",
      "src/db/money/refunds.ts",
      "src/db/money/trip-credit-ledger.ts",
      "src/lib/money/pass-through-fee.ts",
      "src/lib/money/promo-codes.ts",
      "src/features/money/trip-credit/store.ts",
    ])
      expect(classifyScope(file), file).toBe("money");
  });
  it("names safety files from the coverage list", () => {
    for (const file of [
      "src/components/use-page-answering.ts",
      "src/lib/boarding/readiness/calculate.ts",
      "src/lib/bookings/trip-admission.ts",
      "src/lib/accounts/authz.ts",
    ])
      expect(classifyScope(file), file).toBe("safety");
  });
  it("leaves tests, seed data, other areas and look-alike names alone", () => {
    for (const file of [
      "src/lib/boarding/readiness.test.ts",
      "src/db/seed/payments.ts",
      "src/lib/trips/recurrence.ts",
      "src/features/crew-and-boats/calendar-sync/feed-store.ts",
      "src/app/shop/[shopSlug]/orders/[id]/refund-activity.ts",
      "src/test/shop-facts/seed-failed-refund.ts",
      "scripts/mutation/fixtures/pinned/adult.ts",
    ])
      expect(classifyScope(file), file).toBeNull();
  });
  it("filters a changed-path list", () => {
    expect(
      scopeFiles([
        "docs/x.md",
        "src/lib/boarding/readiness/calculate.ts",
        "src/lib/money/money.ts",
      ]),
    ).toEqual(["src/lib/boarding/readiness/calculate.ts", "src/lib/money/money.ts"]);
  });
});

describe("test selection", () => {
  it("reads runtime specifiers and ignores type-only imports", () => {
    const source =
      'import type { A } from "@/lib/a";\nimport { b } from "@/lib/b";\nimport "./c";\nconst d = await import("../d");\nexport { e } from "./e";\n';
    expect(runtimeSpecifiers(source)).toEqual(["@/lib/b", "./c", "../d", "./e"]);
  });
  it("resolves the alias and relative paths with or without an extension", () => {
    expect(resolveSpecifier(ROOT, "src/lib/boarding/x.test.ts", "@/lib/boarding/readiness")).toBe(
      "src/lib/boarding/readiness/index.ts",
    );
    expect(resolveSpecifier(ROOT, "src/lib/boarding/x.test.ts", "./readiness/calculate.ts")).toBe(
      "src/lib/boarding/readiness/calculate.ts",
    );
    expect(resolveSpecifier(ROOT, "src/lib/x.test.ts", "vitest")).toBeNull();
  });
  it("selects importers and colocated siblings, never postgres or guard files", () => {
    const select = buildTestIndex(ROOT);
    const { files } = select("src/lib/bookings/trip-admission.ts");
    expect(files).toContain("src/lib/bookings/trip-admission.test.ts");
    expect(files).toContain("src/lib/bookings/trip-admission-gate.test.ts");
    expect(files.some((file) => file.includes(".postgres.test."))).toBe(false);
    expect(select("scripts/mutation/fixtures/pinned/adult.ts").files).toEqual([
      "scripts/mutation/fixtures/pinned/adult.test.ts",
    ]);
  });
  // src/db/bookings/bookings/ is named by more test files than a run can finish: its baseline outran
  // five minutes on CI (#4904), so it is drilled against the tests named after it.
  it("drills a hub against the tests named after it, and leaves an ordinary module alone", () => {
    const select = buildTestIndex(ROOT);
    const narrowed = select("src/db/bookings/bookings/create.ts");
    const hub = narrowed.files;
    expect(narrowed.narrowedFrom).toBeGreaterThan(HUB_TEST_LIMIT);
    expect(select("src/lib/bookings/trip-admission.ts").narrowedFrom).toBeUndefined();
    expect(hub.length).toBeGreaterThan(0);
    expect(hub.length).toBeLessThanOrEqual(HUB_TEST_LIMIT);
    expect(hub).toContain("src/db/bookings/bookings.test.ts");
    expect(hub).toContain("src/db/bookings/bookings-capacity.test.ts");
    expect(hub.every((file) => /^src\/db\/bookings\/bookings(?:[.-]|\/create\.)/.test(file))).toBe(
      true,
    );
    // Under the limit nothing is narrowed: an importer in another folder still runs.
    const ordinary = select("src/lib/bookings/trip-admission.ts").files;
    expect(ordinary.length).toBeLessThanOrEqual(HUB_TEST_LIMIT);
    expect(ordinary.some((file) => !file.startsWith("src/lib/bookings/trip-admission"))).toBe(true);
  });
});

describe("weekly-files.json", () => {
  it("names only files in scope", () => {
    const weekly = JSON.parse(
      readFileSync(path.join(ROOT, "scripts/mutation/weekly-files.json"), "utf8"),
    );
    expect(weekly.length).toBeGreaterThan(0);
    for (const file of weekly) expect(classifyScope(file), file).not.toBeNull();
  });
});
