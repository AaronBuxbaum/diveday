import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "scripts/check-example.mjs";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "sourceKit");

describe("sourceKit", () => {
  it.each(["withoutComments", "blankComments", "stripComments"])(
    "refuses a check that writes its own %s",
    (name) => {
      expect(lint(`function ${name}(source) {\n  return source;\n}`)).toEqual([`${FILE}:1`]);
    },
  );

  it.each([
    ["exported", "export function stripComments(source) {\n  return source;\n}"],
    ["held in a const", "const stripComments = (source) => source.trim();"],
  ])("refuses one that is %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:1`]);
  });

  it("leaves the shared one, imported, alone", () => {
    expect(
      lint('import { withoutComments } from "./source-tree.mjs";\nwithoutComments("");'),
    ).toEqual([]);
  });

  it("leaves the shared module itself alone", () => {
    expect(
      lint(
        "export function withoutComments(source) {\n  return source;\n}",
        "scripts/source-tree.mjs",
      ),
    ).toEqual([]);
  });
});
