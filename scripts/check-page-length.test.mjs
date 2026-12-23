import { describe, expect, it } from "vitest";

import {
  comparePageLengths,
  countCodeLines,
  countLines,
  FILE_CEILING,
  FILE_LINE_LIMIT,
  FILE_ROOTS,
  FUNCTION_CEILING,
  FUNCTION_LINE_LIMIT,
  functionCounts,
  judgeFileLength,
  judgeFunctions,
  measureFunctions,
  NEAR_LIMIT_BAND,
  nearLimit,
  PAGE_LINE_LIMIT,
} from "./check-page-length.mjs";
import { LARGE_FILE_LINES } from "./guard-read.mjs";

const page = "src/app/shop/[shopSlug]/x/page.tsx";

describe("counting lines", () => {
  it("counts lines the way an editor numbers them", () => {
    expect(countLines("a\nb\nc\n")).toBe(3);
    expect(countLines("a\nb\nc")).toBe(3);
    expect(countLines("")).toBe(0);
  });
});

describe("the page half", () => {
  it("refuses a page over the limit and leaves one at it alone", () => {
    expect(comparePageLengths(new Map([[page, PAGE_LINE_LIMIT + 1]]))[0]).toContain(
      "over the 400-line limit",
    );
    expect(comparePageLengths(new Map([[page, PAGE_LINE_LIMIT]]))).toEqual([]);
  });
});

describe("the function half", () => {
  const long = (n, tag = "") =>
    `${tag}export function Row() {\n${"  a();\n".repeat(n)}}\n`;
  const tag = "// length-ok: over the limit when the rule was set\n";
  const file = "src/lib/x.ts";

  it("refuses an untagged function over the limit, and passes a tagged one", () => {
    expect(judgeFunctions(file, long(FUNCTION_LINE_LIMIT))).toHaveLength(1);
    expect(judgeFunctions(file, long(FUNCTION_LINE_LIMIT, tag))).toEqual([]);
  });

  it("refuses a stale tag and a tagged function over the ceiling", () => {
    expect(judgeFunctions(file, long(3, tag))[0]).toContain("nothing to excuse");
    expect(judgeFunctions(file, long(FUNCTION_CEILING, tag))[0]).toContain("no tag allows");
  });
});

describe("counting code lines", () => {
  it("leaves out blank lines, line comments and block comments", () => {
    expect(
      countCodeLines(["const a = 1;", "", "  // note", "/* one */", "/**", " * two", " */"]),
    ).toBe(1);
  });

  it("counts code after a closing block comment and code with a trailing comment", () => {
    expect(countCodeLines(["/* a", "b */ const c = 1;", "const d = 2; // why"])).toBe(2);
  });

  it("does not take a URL inside a string for a comment", () => {
    expect(countCodeLines(['  const url = "https://example.com";'])).toBe(1);
  });
});

describe("the file half", () => {
  const file = "src/lib/x.ts";
  const tag = "// file-length-ok: over the limit when the rule was set\n";
  const long = (n) => "a();\n".repeat(n);

  it("holds the same line the read guard does", () => {
    expect(FILE_LINE_LIMIT).toBe(LARGE_FILE_LINES);
    expect(FILE_ROOTS).toContain("scripts");
  });

  it("refuses an untagged long file and passes a tagged one", () => {
    expect(judgeFileLength(file, long(FILE_LINE_LIMIT + 1))).toHaveLength(1);
    expect(judgeFileLength(file, tag + long(FILE_LINE_LIMIT))).toEqual([]);
  });

  it("refuses a stale tag and a tagged file over the ceiling", () => {
    expect(judgeFileLength(file, tag + long(3))[0]).toContain("nothing to excuse");
    expect(judgeFileLength(file, tag + long(FILE_CEILING))[0]).toContain("no tag allows");
  });
});

describe("near the limit", () => {
  it("names untagged entries just under the limit, longest first", () => {
    const counts = new Map([
      ["a", 400 - NEAR_LIMIT_BAND + 1],
      ["b", 400],
      ["c", 401],
      ["d", 1],
    ]);
    expect(nearLimit(counts, 400).map((line) => line[0])).toEqual(["b", "a"]);
  });
});
