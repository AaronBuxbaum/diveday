import { describe, expect, it } from "vitest";
import { exceptionTags, judgeFileTag, judgeTags } from "./exception-tags.mjs";

const source = (...lines) => lines.join("\n");
const tag = (text) => `// allow-thing: ${text}`;
const judge = (text, lines) =>
  judgeTags({
    file: "a.ts",
    source: text,
    guard: "thing",
    breaches: lines.map((line) => ({ line, message: "breach" })),
  });

describe("reading a tag", () => {
  it("covers its own line when it trails code, and the next code line when it stands alone", () => {
    const text = source(`run(); ${tag("why")}`, tag("why"), "// more about it", "run();");
    expect(exceptionTags(text, "thing").map((found) => found.covers)).toEqual([1, 4]);
  });

  it("reads a JSX comment and a yaml comment", () => {
    expect(exceptionTags("{/* allow-thing: why */}\n<a />", "thing")[0]).toMatchObject({
      why: "why",
      covers: 2,
    });
    expect(exceptionTags("# allow-thing: why\nx: 1", "thing", { hash: true })).toHaveLength(1);
  });

  it("leaves alone another guard's tag and one quoted in a string", () => {
    expect(exceptionTags("// allow-thing-else: why", "thing")).toEqual([]);
    expect(exceptionTags(`const x = "${tag("why")}";`, "thing")).toEqual([]);
  });
});

describe("judging a file", () => {
  it("passes a tagged breach", () => {
    expect(judge(source(tag("why"), "run();"), [2])).toEqual([]);
  });

  it("refuses an untagged breach", () => {
    expect(judge("run();", [1])).toEqual(["a.ts:1: breach"]);
  });

  it("refuses a tag with no reason", () => {
    expect(judge(source("// allow-thing", "run();"), [2]).join()).toMatch(/gives no reason/);
  });

  it("refuses a tag whose breach is gone", () => {
    expect(judge(source(tag("why"), "run();"), []).join()).toMatch(/nothing to allow/);
  });

  it("holds a whole-file limit the same way", () => {
    const held = (text, breach) =>
      judgeFileTag({ file: "a.ts", source: text, guard: "thing", breach });
    expect(held("x", "too big")).toEqual(["a.ts: too big"]);
    expect(held(source("x", tag("why")), "too big")).toEqual([]);
    expect(held(tag("why"), null).join()).toMatch(/nothing to allow/);
    expect(held("// allow-thing", "too big").join()).toMatch(/gives no reason/);
  });
});
