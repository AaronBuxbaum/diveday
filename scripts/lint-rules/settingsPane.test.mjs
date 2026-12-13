import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/settings/x/page-body.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "settingsPane");

describe("settingsPane", () => {
  it.each([
    [
      "a width of its own",
      'export const P = () => <main className="mx-auto max-w-3xl px-4 py-8 sm:py-10"><p /></main>;',
    ],
    [
      "the pane widened",
      "export const P = () => <main className={`${settingsPaneClass()} max-w-5xl`}><p /></main>;",
    ],
    [
      "another attribute beside the pane",
      'export const P = () => <main className={settingsPaneClass()} id="x"><p /></main>;',
    ],
    ["a bare main", "export const P = () => <main><p /></main>;"],
    ["an empty main", "export const P = () => <main />;"],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("refuses a skeleton as it refuses a page", () => {
    const body =
      'export default function Loading() { return <main className="max-w-2xl"><p /></main>; }';
    expect(lint(body, "src/app/shop/[shopSlug]/settings/dock-day/loading.tsx").length).toBe(1);
    expect(lint(body, "src/app/shop/[shopSlug]/settings/loading.tsx").length).toBe(1);
  });

  it("names settingsPaneClass in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: "export const P = () => <main><p /></main>;\n",
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "settingsPane");
    expect(refusal?.message).toMatch(/<main className=\{settingsPaneClass\(\)\}>/);
  });

  it.each([
    ["the pane", "export const P = () => <main className={settingsPaneClass()}><p /></main>;"],
    ["a section", 'export const P = () => <section className="max-w-3xl"><p /></section>;'],
    [
      "a name that starts with main",
      'export const P = () => <mainly className="x"><p /></mainly>;',
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("holds settings only, and leaves its tests alone", () => {
    const body = 'export const P = () => <main className="max-w-3xl"><p /></main>;';
    expect(lint(body, "src/app/shop/[shopSlug]/boats/page-body.tsx")).toEqual([]);
    expect(lint(body, "src/app/shop/[shopSlug]/settings/x/page.test.tsx")).toEqual([]);
  });
});
