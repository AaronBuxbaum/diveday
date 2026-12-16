import { describe, expect, it } from "vitest";

import {
  isNeverForgivingFieldName,
  NEVER_FORGIVING_FIELD_NAMES,
  NEVER_FORGIVING_PREFIXES,
} from "@/lib/people/forgiving-fields";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/schedule/board/_components/AddPanel.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "forgivingNeverList");
const field = (name) => `export const F = () => <ForgivingInput kind="time" name="${name}" />;`;

describe("forgivingNeverList", () => {
  it.each([...NEVER_FORGIVING_FIELD_NAMES])("refuses %s, as the never-list does", (name) => {
    expect(isNeverForgivingFieldName(name)).toBe(true);
    expect(lint(field(name))).toHaveLength(1);
  });

  it.each(
    NEVER_FORGIVING_PREFIXES.flatMap((prefix) => [`${prefix}Answer`, `${prefix.toUpperCase()}_7`]),
  )("refuses the prefixed %s, as the never-list does", (name) => {
    expect(isNeverForgivingFieldName(name)).toBe(true);
    expect(lint(field(name))).toHaveLength(1);
  });

  it.each([
    ["single quotes", "export const F = () => <ForgivingInput name='seats' kind=\"time\" />;"],
    ["an expression string", 'export const F = () => <ForgivingInput name={"maxDepth"} />;'],
    [
      "an opening tag with children",
      'export const F = () => <ForgivingInput kind="phone" name="emergencyContactPhone">x</ForgivingInput>;',
    ],
    [
      "a name after an arrow in another attribute",
      'export const F = () => <ForgivingInput onChange={(v) => v} name="capacity" />;',
    ],
  ])("refuses a listed name in %s", (_name, body) => {
    expect(lint(body)).toHaveLength(1);
  });

  it.each(["startTime", "endTime", "fullName", "phone", "price", "levelUp", "seat"])(
    "leaves %s alone, as the never-list does",
    (name) => {
      expect(isNeverForgivingFieldName(name)).toBe(false);
      expect(lint(field(name))).toEqual([]);
    },
  );

  it("refuses a listed name on a hyphenated attribute, as the walk it replaced did", () => {
    expect(lint('export const F = () => <ForgivingInput data-name="seats" />;')).toHaveLength(1);
    expect(lint('export const F = () => <ForgivingInput fullname="seats" />;')).toEqual([]);
  });

  it("leaves a plain input and a name read from a prop alone", () => {
    expect(lint('export const F = () => <input name="seats" />;')).toEqual([]);
    expect(lint("export const F = ({ name }) => <ForgivingInput name={name} />;")).toEqual([]);
  });

  it("reads every production tsx under src and no test", () => {
    expect(lint(field("seats"), "src/components/PriceField.tsx")).toHaveLength(1);
    expect(lint(field("seats"), "src/components/PriceField.test.tsx")).toEqual([]);
  });

  it("runs without erroring", () => {
    expect(lintFixtures({ [FILE]: `${field("startTime")}\n` }).errored).toEqual([]);
  });
});
