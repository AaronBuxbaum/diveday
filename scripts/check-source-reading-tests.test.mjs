import { describe, expect, it } from "vitest";
import {
  compareSourceReads,
  isTestFile,
  KNOWN_READER_HELPERS,
  readerHelpers,
  sourceReads,
} from "./check-source-reading-tests.mjs";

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
    [
      "a read of each file the repository's walker hands back",
      'import { sourceFiles } from "../../scripts/source-tree.mjs";\nfor (const file of sourceFiles("src/components")) seen.push(readFileSync(file, "utf8"));',
    ],
    [
      "a renamed read",
      'import { readFileSync as load } from "node:fs";\nconst source = load(join(import.meta.dirname, "page.tsx"), "utf8");',
    ],
    [
      "a renamed read from the promises module",
      'const { readFile: slurp } = await import("node:fs/promises");\nconst source = await slurp("src/app/layout.tsx", "utf8");',
    ],
    ["a stream over a source file", 'const stream = createReadStream("src/app/page.tsx");'],
    [
      "a raw glob over source files",
      'const pages = import.meta.glob("./**/page.tsx", { query: "?raw", import: "default", eager: true });',
    ],
    [
      "a raw glob over a set of extensions",
      'const files = import.meta.glob("../components/**/*.{ts,tsx}", { as: "raw" });',
    ],
  ])("counts %s", (_name, body) => {
    expect(sourceReads(body)).toBe(1);
  });

  it("counts each read, and a source reader's helpers", () => {
    const body =
      'import { readGlobalsCss } from "@/test/stylesheet";\nconst css = readGlobalsCss();\nconst a = readFileSync("a.ts", "utf8");\nconst b = await readFile("b.tsx", "utf8");';
    expect(sourceReads(body, { helpers: new Set(KNOWN_READER_HELPERS) })).toBe(3);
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
      "a glob that imports the modules",
      'const pages = import.meta.glob("./**/page.tsx", { eager: true });',
    ],
    [
      "a raw glob over message bundles",
      'const bundles = import.meta.glob("./**/*.json", { as: "raw" });',
    ],
    [
      "a source path named only in an import",
      'import { origin } from "./relocated-test-origins.ts";\nconst x = readFileSync(fixture, "utf8");',
    ],
    [
      "a test that reads nothing",
      'import { render } from "@testing-library/react";\nrender(<Page />);',
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(sourceReads(body)).toBe(0);
  });
});

describe("readerHelpers", () => {
  const readsPages =
    'import { readFileSync } from "node:fs";\nexport function pageText(dir: string) {\n  return readFileSync(`${dir}/page.tsx`, "utf8");\n}';

  it("finds a new helper under src/test that reads source, and counts a test that imports it", () => {
    const helpers = readerHelpers({ "src/test/reads-pages.ts": readsPages });
    expect(helpers.has("@/test/reads-pages")).toBe(true);
    const viaAlias = 'import { pageText } from "@/test/reads-pages";\nconst text = pageText(dir);';
    expect(sourceReads(viaAlias, { helpers })).toBe(1);
    const viaPath = 'import { pageText } from "./reads-pages";\nconst text = pageText(dir);';
    expect(sourceReads(viaPath, { helpers, file: "src/test/reads-pages.test.ts" })).toBe(1);
  });

  it("follows a helper that only reads through another helper", () => {
    const helpers = readerHelpers({
      "src/test/reads-pages.ts": readsPages,
      "src/test/page-walk.ts":
        'import { pageText } from "./reads-pages";\nexport const walk = (d: string) => pageText(d);',
    });
    expect(helpers.has("@/test/page-walk")).toBe(true);
  });

  it("leaves a helper that reads fixtures alone", () => {
    const helpers = readerHelpers(
      {
        "src/test/fixtures.ts":
          'import { readFileSync } from "node:fs";\nexport const load = (n: string) => JSON.parse(readFileSync(`${n}.json`, "utf8"));',
      },
      [],
    );
    expect([...helpers]).toEqual([]);
  });
});

describe("isTestFile", () => {
  it.each([
    ["a.test.ts", true],
    ["a.test.tsx", true],
    ["a.test.mts", true],
    ["a.spec.ts", true],
    ["a.spec.tsx", true],
    ["a.ts", false],
    ["a.test-support.ts", false],
  ])("%s is a test: %s", (file, expected) => {
    expect(isTestFile(file)).toBe(expected);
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
