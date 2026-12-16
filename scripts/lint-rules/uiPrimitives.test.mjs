import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/components/ui/badge.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "uiPrimitives");

describe("uiPrimitives", () => {
  it.each([
    ["the database", 'import { getDb } from "@/db/client";'],
    ["a message bundle", 'import { DIVER_MESSAGES } from "@/i18n/messages";'],
    ["domain logic", 'import { canRefund } from "@/lib/accounts/authz";'],
    ["a re-export", 'export { money } from "@/lib/money/format";'],
    ["a side-effect import", 'import "@/lib/platform/server-only";'],
    ["a dynamic import", 'export const load = () => import("@/db/client");'],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toHaveLength(1);
  });

  it.each([
    ["motion", 'import { MOTION } from "@/lib/platform/motion";'],
    ["a sibling primitive", 'import { cx } from "./cx";'],
    ["another component", 'import { SiteMark } from "@/components/SiteMark";'],
    ["a package", 'import { z } from "zod";'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves tests, nested folders and the two listed modules alone", () => {
    const body = 'import { getDb } from "@/db/client";';
    expect(lint(body, "src/components/ui/badge.test.tsx")).toEqual([]);
    expect(lint(body, "src/components/ui/ForgivingInput.tsx")).toEqual([]);
    expect(lint(body, "src/components/ui/forgiving-copy.ts")).toEqual([]);
    expect(lint(body, "src/components/SiteMark.tsx")).toEqual([]);
  });

  it.each(["src/components/ui/ForgivingInput.tsx", "src/components/ui/forgiving-copy.ts"])(
    "still needs the listing for %s",
    (listed) => {
      const real = readFileSync(new URL(`../../${listed}`, import.meta.url), "utf8");
      expect(lint(real, listed)).toEqual([]);
      expect(lint(real).length).toBeGreaterThan(0);
    },
  );
});
