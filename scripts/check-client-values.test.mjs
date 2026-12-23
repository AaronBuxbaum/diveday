import { describe, expect, it } from "vitest";
import { clientValueReads } from "./check-client-values.mjs";

const client = '"use client";\nexport const WORDS = { cash: "a" };\nexport function Picker() {}\n';
const tree = (page, extra = {}) => ({
  "src/app/shop/page.tsx": page,
  "src/app/shop/Picker.tsx": client,
  ...extra,
});
const read = { file: "src/app/shop/page.tsx", name: "WORDS", target: "src/app/shop/Picker.tsx" };
const imports = 'import { Picker, WORDS } from "./Picker";\n';

describe("clientValueReads", () => {
  it.each([
    ["an index", "t(WORDS[method]);"],
    ["a property", "t(WORDS.cash);"],
    ["its keys", "Object.keys(WORDS).map(draw);"],
    ["a spread", "const all = { ...WORDS };"],
    ["a loop", "for (const word of WORDS) draw(word);"],
    ["a template", "const id = `$" + "{WORDS}-x`;"],
    ["an unpacking", "const { cash } = WORDS;"],
    ["a read after a quoted comment opener", 'const accept = "image/*";\nWORDS.cash; /* z */'],
    ["a read after a quoted address", 'const at = "//host"; WORDS.cash;'],
  ])("refuses a server module reading %s of a client value", (_, line) => {
    expect(clientValueReads(tree(imports + line))).toEqual([read]);
  });

  it("refuses the read in a module a page renders, under the local name it was given", () => {
    const sources = tree('import { Section } from "@/app/shop/Section";\n', {
      "src/app/shop/Section.tsx":
        'import { WORDS as words } from "./Picker";\nexport const Section = () => words.cash;\n',
    });
    expect(clientValueReads(sources)).toEqual([
      { ...read, file: "src/app/shop/Section.tsx", name: "words" },
    ]);
  });

  it.each([
    ["the whole module", 'import * as picker from "./Picker";\npicker.WORDS.cash;', "picker"],
    ["a default import", 'import words from "./Picker";\nwords.cash;', "words"],
  ])("refuses a read of %s", (_, page, name) => {
    expect(clientValueReads(tree(page))).toEqual([{ ...read, name }]);
  });

  it("allows a component rendered off a whole-module import", () => {
    const page = 'import * as picker from "./Picker";\nexport default () => <picker.Picker />;';
    expect(clientValueReads(tree(page))).toEqual([]);
  });

  it.each([
    ["handing the value to a prop", `${imports}export default () => <main id={WORDS} />;`],
    ["rendering a component", `${imports}export default () => <Picker />;`],
    ["a type", 'import type { WORDS } from "./Picker";\nconst a: typeof WORDS.cash = "a";'],
    ["a comment", `${imports}// WORDS.cash is drawn by the picker`],
  ])("allows %s", (_, page) => {
    expect(clientValueReads(tree(page))).toEqual([]);
  });

  it("leaves a client module, and what only it renders, alone", () => {
    const sources = tree('import { Picker } from "./Picker";\n', {
      "src/app/shop/Picker.tsx": `"use client";\nimport { WORDS } from "./Other";\nimport "./x";\nWORDS.cash;\n`,
      "src/app/shop/Other.tsx": client,
      "src/app/shop/orphan.ts": 'import { WORDS } from "./Other";\nWORDS.cash;\n',
    });
    expect(clientValueReads(sources)).toEqual([]);
  });
});
