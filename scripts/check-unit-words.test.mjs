import { describe, expect, it } from "vitest";
import { copyKeys } from "./check-e2e-hygiene.mjs";
import { judgeUnitWords } from "./check-unit-words.mjs";

const keys = copyKeys({
  diver: { form: { send: "Send it", field: { placeholder: "Your reef" } } },
  staff: {
    divers: { add: "Add diver" },
    a: { save: "Save" },
    b: { save: "Save" },
    fallback: { mock: "Not on this boat" },
    form: { exampleName: "Blue Reef" },
  },
});
const judge = (source, file = "src/components/A.test.tsx") => judgeUnitWords(file, source, keys);

describe("retyped words in unit tests", () => {
  it("refuses a query for words one key holds, naming the key", () => {
    expect(judge('screen.getByRole("button", { name: "Add diver" });')).toEqual([
      'src/components/A.test.tsx:1: "Add diver" is staff("divers.add"). Read it from the bundle by that key.',
    ]);
    expect(judge('queryAllByText("Send it");\nfindByPlaceholderText("Your reef");')).toHaveLength(
      2,
    );
    expect(judge('expect(row).toHaveTextContent("Send it");')).toHaveLength(1);
  });

  it("allows words several keys hold, and sample values", () => {
    expect(judge('screen.getByText("Save");')).toEqual([]);
    expect(judge('screen.getByText("Blue Reef");')).toEqual([]);
    expect(judge('screen.getByText("Not on this boat");')).toEqual([]);
    expect(
      judge('screen.getByText("Not on this boat");', "src/components/MockFallbacks.test.tsx"),
    ).toHaveLength(1);
  });

  it("allows words the test itself passes in", () => {
    expect(judge('render(<A label="Add diver" />);\nscreen.getByText("Add diver");')).toEqual([]);
    expect(judge('const row = { label: "Add diver" };\nscreen.getByText("Add diver");')).toEqual(
      [],
    );
  });

  it("does not take a test title or another assertion for something passed in", () => {
    const source =
      'it("Add diver", () => {\n  expect(html).toContain("Add diver");\n  screen.getByText("Add diver");\n});';
    expect(judge(source)).toHaveLength(1);
  });

  it("takes a tag with a reason, and refuses one with nothing to excuse", () => {
    expect(
      judge('// unit-words-ok: the wording is the subject\nscreen.getByText("Add diver");'),
    ).toEqual([]);
    expect(judge('// unit-words-ok: stale\nscreen.getByText("Save");')).toHaveLength(1);
  });
});
