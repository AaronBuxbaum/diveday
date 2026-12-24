// The small spec, helper and import graph the visual selection tests share.

import { helperBodies } from "./visual-capture-source.mjs";

/** A `playwright test --list --reporter=json` report of two describes, as the real one nests. */
export const report = {
  suites: [
    {
      title: "visual.spec.ts",
      file: "visual.spec.ts",
      specs: [],
      suites: [
        {
          title: "light mode",
          file: "visual.spec.ts",
          specs: [
            { title: "the gear register renders true to the design (light)", line: 3 },
            { title: "the day spine renders true to the design (light)", line: 7 },
            { title: "a trip's crew renders true to the design (light)", line: 11 },
            { title: "the public course page renders true to the design (light)", line: 15 },
            { title: "the walk-in counter renders true to the design (light)", line: 19 },
          ],
          suites: [],
        },
      ],
    },
  ],
};

export const source = [
  'const GEAR = "/shop/blue-mantis/gear";', // 1
  "", // 2
  "test(`the gear register renders true to the design (${scheme})`, async ({ page }) => {", // 3
  "  await page.goto(GEAR);", // 4
  "});", // 5
  "", // 6
  "test(`the day spine renders true to the design (${scheme})`, async ({ page }) => {", // 7
  '  await page.goto("/shop/blue-mantis");', // 8
  "});", // 9
  "", // 10
  "test(`a trip's crew renders true to the design (${scheme})`, async ({ page }) => {", // 11
  "  await openSailedTrip(page);", // 12
  "});", // 13
  "", // 14
  "test(`the public course page renders true to the design (${scheme})`, async ({ page }) => {", // 15
  '  await page.goto("/s/blue-mantis/courses/open-water");', // 16
  "});", // 17
  "", // 18
  "test(`the walk-in counter renders true to the design (${scheme})`, async ({ page }) => {", // 19
  "  await openWalkIn(page);", // 20
  "});", // 21
].join("\n");

export const helpers = new Map([
  ...helperBodies(source),
  ...helperBodies(
    [
      "async function openSailedTrip(page: Page) {",
      '  await page.goto("/shop/blue-mantis/schedule/board");',
      '  await page.getByRole("link", { name: SAILED }).click();',
      "}",
    ].join("\n"),
  ),
]);

/** The import graph `e2e-affected.mjs` builds, by hand: two pages and what they import. */
export const graph = new Map([
  ["src/app/shop/[shopSlug]/gear/page.tsx", new Set(["src/lib/gear/gear.ts"])],
  ["src/app/s/[shopSlug]/courses/[slug]/page.tsx", new Set(["src/lib/training/courses.ts"])],
  ["src/lib/gear/gear.ts", new Set()],
  ["src/lib/training/courses.ts", new Set()],
  ["src/lib/orphan.ts", new Set()],
]);
