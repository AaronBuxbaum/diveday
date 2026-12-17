import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { lintFixtures } from "./lint-fixtures.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const RULE = "chromeOffset";

function counts(cases) {
  const files = Object.fromEntries(
    cases.map(([name, body], index) => [
      name.startsWith("src/") || name.startsWith("e2e/") ? name : `src/components/case${index}.tsx`,
      `${body}\n`,
    ]),
  );
  const { diagnostics, errored } = lintFixtures(files);
  expect(errored).toEqual([]);
  return Object.keys(files).map(
    (file) => diagnostics.filter((d) => d.file === file && d.rule === RULE).length,
  );
}

const refused = (cases) => {
  const found = counts(cases);
  expect(cases.filter((_, index) => found[index] === 0).map(([name]) => name)).toEqual([]);
};

const leftAlone = (cases) => {
  const found = counts(cases);
  expect(cases.filter((_, index) => found[index] > 0).map(([name]) => name)).toEqual([]);
};

const jsx = (attribute) => `export const C = () => <div ${attribute} />;`;

describe("chromeOffset", () => {
  it("refuses each shape the walk it replaced refused", () => {
    refused([
      ["a measured sticky top", jsx('className="sticky top-[68px] z-20"')],
      ["a measured padding", jsx('className="pt-[68px]"')],
      ["a scroll margin in rem", jsx('className="scroll-mt-[3.5rem]"')],
      ["a calc with a measured part", jsx('className="sticky top-[calc(68px+1rem)]"')],
      ["a class split across arguments", 'export const c = cx("sticky z-20", "top-[68px]");'],
      [
        "a wrapped template",
        "export const C = () => <div className={`sticky z-20\n  top-[68px]`} />;",
      ],
      ["a sticky top from the scale", jsx('className="sticky top-20 z-10"')],
      ["a fixed top from the scale", jsx('className="fixed inset-x-0 top-20 z-40"')],
      ["a half step from zero", jsx('className="sticky top-0.5"')],
      ["inset-y, bare number", 'export const c = "inset-y-[12]";'],
      ["scroll padding in em", 'export const c = "scroll-pt-[2em]";'],
      [
        "bottom, mt and inset-x",
        'export const c = ["bottom-[4px]", "mt-[1px]", "inset-x-[3rem]"];',
      ],
      [
        "a measured offset after one that reads the bar",
        'export const c = "top-[calc(var(--chrome-h))] pt-[2px]";',
      ],
      [
        "a measured offset before one that reads the bar",
        'export const c = "pt-[2px] top-[calc(var(--chrome-h))]";',
      ],
      ["a variant prefix on the offset", jsx('className="md:top-[68px]"')],
      ["single quotes", "export const c = 'sticky top-4';"],
      [
        "a ternary inside a template",
        "export const c = (on) => `sticky ${on ? 'top-20' : 'top-0'}`;",
      ],
      [
        "a function declaration body",
        'export function c() {\n  const x = 1;\n  return wrap(x, "fixed top-16 z-50");\n}',
      ],
      ["a string type", 'export type Pin = "sticky top-12";'],
      ["JSX text", "export const C = () => <code>top-[68px]</code>;"],
      ["a regex", "export const r = /top-[68px]/;"],
      ["src/app/s/x/page.tsx", jsx('className="pt-[68px]"')],
      ["src/features/day/x.ts", 'export const c = "pt-[68px]";'],
      ["e2e/x.spec.ts", 'export const c = "pt-[68px]";'],
      ["src/components/chrome/ChromeBar.tsx", 'export const c = "sticky top-14";'],
    ]);
  });

  it("leaves alone what names what it clears, and what is not pinned", () => {
    leftAlone([
      ["the viewport's top", jsx('className="sticky top-0 z-30"')],
      ["the bar's token", jsx('className="sticky top-(--chrome-h) z-20"')],
      ["a calc over the bar", jsx('className="scroll-mt-[calc(var(--chrome-h)+11rem)]"')],
      [
        "a calc over the dock",
        jsx('className="fixed bottom-[calc(1rem+var(--dock-clearance,0rem))]"'),
      ],
      ["a viewport unit", jsx('className="pt-[12vh]"')],
      ["a percentage", jsx('className="top-[50%]"')],
      ["an absolute element", jsx('className="absolute top-11 bottom-2"')],
      ["a focus-only overlay", jsx('className="focus:fixed focus:top-2"')],
      ["a longer word", 'export const c = "desktop-[68px]";'],
      ["a comment", "// sticky top-[68px]\nexport const c = 1;"],
      ["src/components/x.test.tsx", jsx('className="pt-[68px]"')],
      ["src/lib/x.ts", 'export const c = "pt-[68px]";'],
    ]);
  });

  it("lints the chrome module itself, which needs no exclusion", () => {
    const dir = path.join(ROOT, "src/components/chrome");
    const files = readdirSync(dir)
      .filter((name) => /\.tsx?$/.test(name) && !name.includes(".test."))
      .map((name) => [`src/components/chrome/${name}`, readFileSync(path.join(dir, name), "utf8")]);
    expect(files.length).toBeGreaterThan(0);
    leftAlone(files);
  });

  it("runs without erroring", () => {
    expect(
      lintFixtures({ "src/components/A.tsx": `${jsx('className="top-0"')}\n` }).errored,
    ).toEqual([]);
  });
});
