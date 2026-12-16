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
 * Two rules, each with today's violations banked below as a ratchet: a
 * listed file may be fixed (and must then be deleted from its list, so the
 * number only falls), and a file that is not listed may not break the rule.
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

/** `ui/` modules with no test beside them today (rule 2). */
const UI_WITHOUT_TEST = new Set<string>([
  "src/components/ui/DateInput.tsx",
  "src/components/ui/DisclosureCaret.tsx",
  "src/components/ui/FieldErrorFocus.tsx",
  "src/components/ui/FilterChipsScroller.tsx",
  "src/components/ui/StickyActionsInset.tsx",
  "src/components/ui/forgiving-copy.ts",
  "src/components/ui/group-label.tsx",
  "src/components/ui/rail.ts",
  "src/components/ui/reveal-event.ts",
  "src/components/ui/settled-mark.ts",
  "src/components/ui/tone.ts",
]);

const isTest = (file: string) => /\.test\.tsx?$/.test(file);

const uiModules = readdirSync(path.join(ROOT, UI))
  .filter((name) => /\.tsx?$/.test(name) && !isTest(name))
  .map((name) => `${UI}/${name}`);

function hasTestBeside(file: string): boolean {
  const base = file.replace(/\.tsx?$/, "");
  return [".test.ts", ".test.tsx"].some((ext) => existsSync(path.join(ROOT, base + ext)));
}

function reportDelta(label: string, found: Set<string>, banked: Set<string>) {
  const added = [...found].filter((file) => !banked.has(file)).sort();
  const fixed = [...banked].filter((file) => !found.has(file)).sort();
  expect(added, `${label}: new violations (fix them, do not bank them)`).toEqual([]);
  expect(fixed, `${label}: fixed, so delete them from the baseline (it only falls)`).toEqual([]);
}

describe("ui/ is the primitive set", () => {
  it("has a test beside every module", () => {
    reportDelta(
      "ui modules without a test",
      new Set(uiModules.filter((file) => !hasTestBeside(file))),
      UI_WITHOUT_TEST,
    );
  });
});
