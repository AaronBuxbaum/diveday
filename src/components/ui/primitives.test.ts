import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * **`ui/` is the primitive set, by rule**. The component tree has
 * three tiers: `ui/` takes words as props and knows no domain, `components/`
 * is the composition shared across routes, and `_components/` is one route's
 * own. This test holds `ui/` to that. `components/` is not held to "two or
 * more routes": a component whose last second user goes away stays put, not
 * moved for the sake of a count.
 *
 * Two rules:
 *
 * 1. A `ui/` module imports nothing from `@/db` or `@/i18n`, and from `@/lib`
 *    only `motion`: the `uiPrimitives` lint rule.
 * 2. A `ui/` module has a test beside it (`name.test.ts(x)`).
 *
 * Rule 1 is a lint rule and rule 2 a file check: the rules are about who imports
 * whom, which needs no render.
 */

const ROOT = process.cwd();
const UI = "src/components/ui";

const isTest = (file: string) => /\.test\.tsx?$/.test(file);

const uiModules = readdirSync(path.join(ROOT, UI))
  .filter((name) => /\.tsx?$/.test(name) && !isTest(name))
  .map((name) => `${UI}/${name}`);

function hasTestBeside(file: string): boolean {
  const base = file.replace(/\.tsx?$/, "");
  return [".test.ts", ".test.tsx"].some((ext) => existsSync(path.join(ROOT, base + ext)));
}

describe("ui/ is the primitive set", () => {
  it("has a test beside every module", () => {
    expect(uiModules.filter((file) => !hasTestBeside(file))).toEqual([]);
  });
});
