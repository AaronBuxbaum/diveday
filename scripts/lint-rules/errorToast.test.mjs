import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/components/X.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "errorToast");

describe("errorToast", () => {
  it("refuses an alert component drawn on the page, the old guard's case", () => {
    expect(lint('export const X = () => <p role="alert" className="text-danger">no</p>;')).toEqual([
      `${FILE}:1`,
    ]);
  });

  it.each([
    ["in braces", 'export const X = () => <p role={"alert"}>no</p>;'],
    ["in a template", "export const X = () => <p role={`alert`}>no</p>;"],
    [
      "in a feature component",
      'export const X = () => <p role="alert">no</p>;',
      "src/features/day/Y.tsx",
    ],
    [
      "beside a listed file",
      'export const X = () => <p role="alert">Boat departures overlap</p>;',
      "src/app/shop/[shopSlug]/schedule/board/_components/Other.tsx",
    ],
  ])("refuses one %s", (_name, body, file = FILE) => {
    expect(lint(body, file)).toEqual([`${file}:1`]);
  });

  it("names the toast in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: 'export const X = () => <p role="alert">no</p>;\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "errorToast");
    expect(refusal?.message).toMatch(/ErrorToast.*FormStatus/s);
  });

  it.each([
    ["the toast drawn by name", "export const X = ({ x }) => <ErrorToast message={x} />;"],
    ["a status region", 'export const X = () => <p role="status">saved</p>;'],
    ["the words in a comment", '/** `role="alert"` is the toast */\nexport const X = () => null;'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it.each([
    "src/components/Toast.tsx",
    "src/components/ui/form.tsx",
    "src/features/boarding/offline-manifest/CheckpointNav.tsx",
    "src/app/shop/[shopSlug]/trips/[id]/manifest/_components/StageStrip.tsx",
    "src/app/shop/[shopSlug]/schedule/board/_components/ScheduleBuilder.tsx",
    "src/components/X.test.tsx",
  ])("leaves the listed file %s alone", (file) => {
    expect(lint('export const X = () => <p role="alert">no</p>;', file)).toEqual([]);
  });
});
