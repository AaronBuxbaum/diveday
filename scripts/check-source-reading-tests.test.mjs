import { describe, expect, it } from "vitest";
import { compareSourceReads, sourceReads } from "./check-source-reading-tests.mjs";

describe("sourceReads", () => {
  it.each([
    [
      "a component's source read beside it",
      'const source = readFileSync(join(import.meta.dirname, "page-body.tsx"), "utf8");',
    ],
    [
      "a URL built first and read after",
      'const url = new URL("./actions.ts", import.meta.url);\nconst source = readFileSync(url, "utf8");',
    ],
    ["the stylesheet", 'const css = readFileSync("src/app/globals.css", "utf8");'],
    [
      "a walk over every source under a folder",
      'for (const file of readdirSync(dir).filter((name) => /\\.tsx?$/.test(name))) {\n  texts.push(readFileSync(join(dir, file), "utf8"));\n}',
    ],
    ["a raw import of a module", 'import source from "./RentOutPanel.tsx?raw";'],
  ])("counts %s", (_name, body) => {
    expect(sourceReads(body)).toBe(1);
  });

  it("counts each read, and a source reader's helpers", () => {
    const body =
      'import { readGlobalsCss } from "@/test/stylesheet";\nconst css = readGlobalsCss();\nconst a = readFileSync("a.ts", "utf8");\nconst b = await readFile("b.tsx", "utf8");';
    expect(sourceReads(body)).toBe(3);
  });

  it.each([
    [
      "a message bundle",
      'const bundle = JSON.parse(readFileSync("src/i18n/locales/en-US/diver.json", "utf8"));',
    ],
    [
      "a binary fixture",
      'const fit = readFileSync(join(import.meta.dirname, "fixtures", "dive.fit"));',
    ],
    [
      "a glossary page",
      'const glossary = await readFile("docs/product/glossary/operations.md", "utf8");',
    ],
    ["an image", 'const png = readFileSync("public/icon-512.png");'],
    [
      "a named data file in a test that mentions source paths as data",
      'const moduleId = "src/z.test.ts";\nconst artifact = JSON.parse(readFileSync(join(root, "durations.json"), "utf8"));',
    ],
    [
      "a source path named only in a comment",
      '// reads page.tsx\nconst x = readFileSync(fixture, "utf8");',
    ],
    [
      "a test that reads nothing",
      'import { render } from "@testing-library/react";\nrender(<Page />);',
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(sourceReads(body)).toBe(0);
  });
});

describe("compareSourceReads", () => {
  it("refuses a test that is not on the list, and names the rendered fix", () => {
    const [refusal] = compareSourceReads({ "src/app/x.test.ts": 1 }, {});
    expect(refusal).toContain(
      "src/app/x.test.ts: reads product source as text (1), and it is not on the list",
    );
    expect(refusal).toContain("RentOutPanel.composition.test.ts");
  });

  it("refuses a listed test that reads more", () => {
    expect(compareSourceReads({ "src/app/x.test.ts": 3 }, { "src/app/x.test.ts": 2 })[0]).toContain(
      "3 source reads, 2 allowed",
    );
  });

  it("asks for a shrunk list to be banked, and leaves an unchanged one alone", () => {
    expect(compareSourceReads({}, { "src/app/x.test.ts": 1 })[0]).toContain("--write");
    expect(compareSourceReads({ "src/app/x.test.ts": 1 }, { "src/app/x.test.ts": 1 })).toEqual([]);
  });
});
