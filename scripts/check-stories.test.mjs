import { describe, expect, it } from "vitest";

import { auditStories, parseMarkers, parseStories, renderReport } from "./check-stories.mjs";

const doc = [
  "# Front desk",
  "",
  "### DESK-01 Check a diver in",
  "**Done when**",
  "- one tap",
  "",
  "### DESK-02 Turn away a blocked diver",
  "**Gap:** #123 no test yet",
  "",
  "### DESK-03 A hint a person judges",
  "**Judged:** read it on the demo shop",
  "",
  "### DESK-04 Nobody owns this",
].join("\n");

const stories = parseStories(doc, "docs/product/stories/front-desk.md");
const spec = (...lines) => parseMarkers(lines.join("\n"), "e2e/a.spec.ts");

describe("check-stories", () => {
  it("reads ids, gaps and judged lines under the right story", () => {
    expect(stories.map((s) => [s.id, s.gap, s.judged])).toEqual([
      ["DESK-01", null, false],
      ["DESK-02", 123, false],
      ["DESK-03", null, true],
      ["DESK-04", null, false],
    ]);
    expect(stories[0].persona).toBe("Front desk");
  });

  it("accepts a marker above a test, past other comments, with several ids", () => {
    const markers = spec("// story: DESK-01, DESK-04", "// why", 'test("x", async () => {});');
    const { problems } = auditStories(stories, markers);
    expect(problems).toEqual([]);
  });

  it("names the story nobody owns", () => {
    const { problems } = auditStories(stories, []);
    expect(problems).toHaveLength(2);
    expect(problems.join("\n")).toContain("DESK-04");
  });

  it("refuses an unknown id, a dangling marker, a skipped proof and a stale gap", () => {
    const markers = [
      ...spec("// story: NOPE-01", 'test("a", () => {});'),
      ...spec("// story: DESK-01", "const x = 1;"),
      ...spec("// story: DESK-04", 'test.skip("b", () => {});'),
      ...spec("// story: DESK-02", 'it("c", () => {});'),
    ];
    const text = auditStories(stories, markers).problems.join("\n");
    expect(text).toContain("NOPE-01 is not a story");
    expect(text).toContain("directly above");
    expect(text).toContain("skipped test");
    expect(text).toContain("delete its **Gap:** #123");
  });

  it("leaves a gap with an issue and a judged story alone, and reports them", () => {
    const markers = spec("// story: DESK-01, DESK-04", 'test("x", () => {});');
    const { problems, proof } = auditStories(stories, markers);
    expect(problems).toHaveLength(0);
    expect(renderReport(stories, proof)).toContain("gap #123");
  });

  it("refuses a gap line with no issue number and a duplicate id", () => {
    const bad = parseStories("# P\n### AB-01 One\n**Gap:** later\n### AB-01 Again\n", "p.md");
    const text = auditStories(bad, []).problems.join("\n");
    expect(text).toContain("names no issue");
    expect(text).toContain("also used");
  });
});

describe("a marker on a test that does not run", () => {
  const declared = (...lines) => spec(...lines).map((marker) => marker.declared);
  const body = ['test("x", async () => {', "  await go();", "});"];

  it.each([
    ["a skipped suite", ['test.describe.skip("s", () => {', "// story: DESK-01", ...body, "});"]],
    ["a skip in the body", ["// story: DESK-01", body[0], '  test.skip(true, "later");', "});"]],
    ["a quarantine tag", ["// story: DESK-01", 'test("x @quarantine", async () => {});']],
    [
      "a skipping hook",
      ['test.beforeEach(() => test.skip(true, "no"));', "// story: DESK-01", ...body],
    ],
    ["it.todo", ["// story: DESK-01", 'it.todo("x");']],
    ["it.skip", ["// story: DESK-01", 'it.skip("x", () => {});']],
    [
      "describe.skip",
      ['describe.skip("s", () => {', "// story: DESK-01", 'it("x", () => {});', "});"],
    ],
    ["it.skipIf", ["// story: DESK-01", 'it.skipIf(slow)("x", () => {});']],
    [
      "describe.skipIf",
      ['describe.skipIf(slow)("s", () => {', "// story: DESK-01", 'it("x", () => {});', "});"],
    ],
    ["it.runIf", ["// story: DESK-01", 'it.runIf(fast)("x", () => {});']],
  ])("refuses %s", (_, lines) => {
    expect(declared(...lines)).toEqual(["disabled"]);
  });

  it("leaves a running test beside a skipped one alone", () => {
    expect(
      declared(
        'describe("s", () => {',
        '  it.skip("other", () => {});',
        "  // story: DESK-01",
        '  it.each([1])("x %s", () => {});',
        "});",
      ),
    ).toEqual(["test"]);
  });
});
