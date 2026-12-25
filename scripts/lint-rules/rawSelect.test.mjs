import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/components/Probe.tsx";
const COMPONENT = "src/components/ui/Select.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "rawSelect");

describe("rawSelect", () => {
  it.each([
    ["a saved choice", "export const p = <select defaultValue='a'><option>a</option></select>;"],
    [
      "a held choice",
      "export const p = (v, f) => (\n  <select\n    value={v}\n    onChange={f}\n  />\n);",
    ],
  ])("refuses %s in a raw select", (_name, body) => {
    expect(lint(body)).toHaveLength(1);
  });

  it.each([
    [
      "the shared dropdown",
      "export const p = <Select defaultValue='a'><option>a</option></Select>;",
    ],
    ["another element", "export const p = <selectedcontent />;"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves tests alone, and needs its listing for the component that draws the element", () => {
    const raw = "export const p = <select />;";
    expect(lint(raw, "src/components/Probe.test.tsx")).toEqual([]);
    const real = readFileSync(new URL(`../../${COMPONENT}`, import.meta.url), "utf8");
    expect(lint(real, COMPONENT)).toEqual([]);
    expect(lint(real)).toHaveLength(1);
  });
});
