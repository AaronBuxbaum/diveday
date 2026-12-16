import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/(token)/claim/[token]/page.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "shellTitleClass");

describe("shellTitleClass", () => {
  it.each([
    ["a JSX class", '<h1 className="text-3xl font-bold tracking-tight">Claim</h1>'],
    [
      "a string beside other classes",
      '<h1 className={cx("mt-2 text-3xl font-bold tracking-tight", x)} />',
    ],
    ["a template", "<h1 className={`${gap} text-3xl font-bold tracking-tight`} />"],
  ])("refuses the title spelled in %s", (_name, element) => {
    expect(lint(`export const P = () => ${element};`)).toHaveLength(1);
  });

  it.each([
    ["the shared constant", "<h1 className={SHELL_TITLE_CLASS}>Claim</h1>"],
    ["another rung", '<h1 className="text-2xl font-bold tracking-tight">Claim</h1>'],
  ])("leaves %s alone", (_name, element) => {
    expect(lint(`export const P = () => ${element};`)).toEqual([]);
  });

  it("leaves the ramp and tests alone", () => {
    const body = 'export const SHELL_TITLE_CLASS = "text-3xl font-bold tracking-tight";';
    expect(lint(body, "src/components/ui/typography.ts")).toEqual([]);
    expect(lint(body, "src/components/ui/typography.test.ts")).toEqual([]);
    expect(lint(body, "src/lib/x.ts")).toHaveLength(1);
  });
});
