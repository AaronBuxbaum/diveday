import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/(marketing)/product/page.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "subTitleWrap");

describe("subTitleWrap", () => {
  it.each([
    [
      "a balance after the rung",
      "export const P = () => <h3 className={`${SUB_TITLE_CLASS} text-balance`}>x</h3>;",
    ],
    ["a nowrap after the rung", "export const c = `${SUB_TITLE_CLASS} mt-2 text-nowrap`;"],
    ["a wrap after the rung", "export const c = `${SUB_TITLE_CLASS} text-wrap`;"],
    ["a pretty before the rung", "export const c = `text-pretty ${SUB_TITLE_CLASS}`;"],
    ["a balance before the rung", "export const c = `mb-1 text-balance ${SUB_TITLE_CLASS}`;"],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("refuses it in a .ts file too", () => {
    expect(lint("export const c = `${SUB_TITLE_CLASS} text-balance`;", "src/lib/x.ts").length).toBe(
      1,
    );
  });

  it("names typography.ts in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: "export const c = `${SUB_TITLE_CLASS} text-balance`;\n",
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "subTitleWrap");
    expect(refusal?.message).toContain("typography.ts");
  });

  it.each([
    ["the rung alone", "export const P = () => <h3 className={SUB_TITLE_CLASS}>x</h3>;"],
    ["the rung with spacing", "export const c = `${SUB_TITLE_CLASS} mt-2`;"],
    ["another rung with a wrap", "export const c = `${DISPLAY_TITLE_CLASS} text-balance`;"],
    ["text ink beside the rung", "export const c = `${SUB_TITLE_CLASS} text-muted`;"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves tests alone", () => {
    expect(lint("export const c = `${SUB_TITLE_CLASS} text-balance`;", "src/x.test.tsx")).toEqual(
      [],
    );
  });
});
