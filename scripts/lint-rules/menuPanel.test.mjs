import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/components/chrome/LanguagePicker.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "menuPanel");

describe("menuPanel", () => {
  it.each([
    [
      "a panel on a className",
      'export const M = () => <div className="absolute rounded-inset bg-surface p-2 shadow-lg" />;',
    ],
    ["a panel in a constant", 'export const PANEL = "rounded-inset p-1 shadow-lg";'],
    ["a panel built by a helper call", 'export const c = cn("rounded-inset", "shadow-lg", "p-2");'],
    [
      "a panel in a template",
      "export const c = (x: string) => `${x} rounded-inset shadow-lg p-1`;",
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBeGreaterThan(0);
  });

  it("refuses it in a .ts file as in a .tsx file", () => {
    expect(lint('export const PANEL = "rounded-inset p-2 shadow-lg";', "src/lib/x.ts").length).toBe(
      1,
    );
  });

  it("names MENU_PANEL in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: 'export const PANEL = "rounded-inset p-2 shadow-lg";\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "menuPanel");
    expect(refusal?.message).toContain("MENU_PANEL");
  });

  it.each([
    ["the recipe", "export const M = () => <div className={MENU_PANEL} />;"],
    ["a card", 'export const c = "rounded-inset p-2 shadow-sm";'],
    ["a wider padding", 'export const c = "rounded-inset p-4 shadow-lg";'],
    ["an axis padding", 'export const c = "rounded-inset px-2 shadow-lg";'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves menu.ts and tests alone", () => {
    const body = 'export const PANEL = "rounded-inset p-2 shadow-lg";';
    expect(lint(body, "src/components/ui/menu.ts")).toEqual([]);
    expect(lint(body, "src/components/ui/menu.test.ts")).toEqual([]);
  });
});
