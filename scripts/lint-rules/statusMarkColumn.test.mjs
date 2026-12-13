import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/components/ShopNotice.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "statusMarkColumn");

describe("statusMarkColumn", () => {
  it.each([
    [
      "a hand-rolled column",
      'export const N = () => <div><span className="shrink-0"><StatusMark variant="danger" inline /></span><p>x</p></div>;',
    ],
    [
      "one with the mark on its own line",
      'export const N = () => (\n  <span className="shrink-0">\n    <StatusMark variant="warning" />\n  </span>\n);',
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("refuses it in any surface", () => {
    const body =
      'export const N = () => <span className="shrink-0"><StatusMark variant="danger" /></span>;';
    expect(lint(body, "src/app/shop/[shopSlug]/trips/[id]/_components/Row.tsx").length).toBe(1);
  });

  it("names StatusMarkColumn in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]:
        'export const N = () => <span className="shrink-0"><StatusMark variant="danger" /></span>;\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "statusMarkColumn");
    expect(refusal?.message).toContain("StatusMarkColumn");
  });

  it.each([
    ["the column", 'export const N = () => <StatusMarkColumn variant="danger" />;'],
    [
      "a shrink-0 span around something else",
      'export const N = () => <span className="shrink-0"><Icon /></span>;',
    ],
    [
      "a span with more classes",
      'export const N = () => <span className="shrink-0 pt-1"><StatusMark variant="danger" /></span>;',
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves StatusMark.tsx and tests alone", () => {
    const body =
      'export const N = () => <span className="shrink-0"><StatusMark variant="danger" /></span>;';
    expect(lint(body, "src/components/ui/StatusMark.tsx")).toEqual([]);
    expect(lint(body, "src/components/ui/StatusMark.test.tsx")).toEqual([]);
  });
});
