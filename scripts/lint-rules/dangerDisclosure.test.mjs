import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/settings/data/page-body.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "dangerDisclosure");

describe("dangerDisclosure", () => {
  it.each([
    [
      "a danger border on the tag",
      'export const P = () => <details className="rounded-lg border border-danger"><summary>Erase</summary></details>;',
    ],
    [
      "a danger wash on the tag",
      'export const P = () => <details className="bg-danger/5 p-4"><summary>Erase</summary></details>;',
    ],
    [
      "one beside an open attribute",
      'export const P = () => <details open className="border-danger"><summary>Erase</summary></details>;',
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("names DangerDisclosure in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]:
        'export const P = () => <details className="border-danger"><summary>x</summary></details>;\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "dangerDisclosure");
    expect(refusal?.message).toContain("DangerDisclosure");
  });

  it.each([
    [
      "the band",
      'export const P = () => <DangerDisclosure summary="Erase"><p /></DangerDisclosure>;',
    ],
    [
      "a plain disclosure",
      'export const P = () => <details className="rounded-lg border border-border"><summary>More</summary></details>;',
    ],
    [
      "danger ink inside the disclosure",
      'export const P = () => <details><summary className="text-danger border-danger">Erase</summary></details>;',
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves disclosure.tsx and tests alone", () => {
    const body =
      'export const P = () => <details className="border-danger"><summary>x</summary></details>;';
    expect(lint(body, "src/components/ui/disclosure.tsx")).toEqual([]);
    expect(lint(body, "src/components/ui/disclosure.test.tsx")).toEqual([]);
  });
});
