import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/components/List.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "numberedList");

describe("numberedList", () => {
  it("refuses browser numbering, the old guard's case", () => {
    expect(lint('export const L = () => <ol className="list-decimal ps-5" />;')).toEqual([
      `${FILE}:1`,
    ]);
  });

  it.each([
    ["an arbitrary-value class", 'export const L = () => <ol className="list-[decimal]" />;'],
    ["a class in a string", 'export const classes = "ps-5 list-decimal";'],
    ["a class in a template", "export const classes = (x) => `${x} list-decimal`;"],
    ["a style property", 'export const L = () => <ol style={{ listStyleType: "decimal" }} />;'],
    ["an inline style string", 'export const css = "ol { list-style: decimal }";'],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:1`]);
  });

  it.each([
    ["src/app/globals.css", ".steps {\n  list-style: decimal;\n}"],
    ["src/components/print.css", ".steps {\n  list-style-type: decimal;\n}"],
  ])("refuses browser numbering in %s", (file, body) => {
    expect(lint(body, file)).toEqual([`${file}:2`]);
  });

  it("names the way out in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: 'export const L = () => <ol className="list-decimal" />;\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "numberedList");
    expect(refusal?.message).toMatch(/bullets, plain sentences or a heading per item/);
  });

  it.each([
    [
      "a bullet list and a plain ol",
      'export const L = () => <><ul className="list-disc ps-5" /><ol className="grid" /></>;',
    ],
    ["the words in a comment", "/** never list-decimal */\nexport const L = () => null;"],
    ["a bullet style", 'export const L = () => <ol style={{ listStyleType: "disc" }} />;'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves a bullet list in css alone", () => {
    expect(lint(".steps {\n  list-style: disc;\n}", "src/app/globals.css")).toEqual([]);
  });

  it("leaves a test alone", () => {
    expect(
      lint(
        'export const L = () => <ol className="list-decimal" />;',
        "src/components/List.test.tsx",
      ),
    ).toEqual([]);
  });
});
