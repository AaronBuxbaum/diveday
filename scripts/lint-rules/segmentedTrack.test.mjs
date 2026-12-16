import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/settings/_components/LookToggle.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "segmentedTrack");

describe("segmentedTrack", () => {
  it.each([
    [
      "a JSX class",
      '<div role="radiogroup" className="flex rounded-inset bg-surface-sunken p-1" />',
    ],
    [
      "a template around an interpolation",
      "<div className={`inline-flex ${gap} rounded-inset bg-surface-sunken p-1`} />",
    ],
  ])("refuses a hand-spelled track in %s", (_name, element) => {
    expect(lint(`export const T = () => ${element};`).length).toBeGreaterThan(0);
  });

  it("refuses a track held in a constant", () => {
    expect(lint('export const TRACK = "rounded-inset bg-surface-sunken p-1";')).toHaveLength(1);
  });

  it.each([
    ["a sunken well with more padding", '<div className="rounded-inset bg-surface-sunken p-4" />'],
    [
      "a padded inset without the sunken ground",
      '<div className="rounded-inset bg-surface p-1" />',
    ],
    ["a p-1.5", '<div className="rounded-inset bg-surface-sunken p-1.5" />'],
  ])("leaves %s alone", (_name, element) => {
    expect(lint(`export const T = () => ${element};`)).toEqual([]);
  });

  it("leaves the recipe and tests alone", () => {
    const body = 'export const TRACK = "rounded-inset bg-surface-sunken p-1";';
    expect(lint(body, "src/components/ui/segmented.ts")).toEqual([]);
    expect(lint(body, "src/components/ui/segmented.test.ts")).toEqual([]);
  });
});
