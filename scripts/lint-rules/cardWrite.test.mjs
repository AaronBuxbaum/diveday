import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/gear/nitrox.ts";
const lint = (body, file = FILE) =>
  refusals({ [file]: `import { cards } from "@/db/schema";\n${body}\n` }, "cardWrite");
const UPDATE = "export const f = (tx) => tx.update(cards).set({ status: null });";

describe("cardWrite", () => {
  it.each([
    ["a card filed", "export const f = (tx, row) => tx.insert(cards).values(row);"],
    ["a card certified", UPDATE],
    ["a card dropped", "export const f = (tx) => tx.delete(cards);"],
    ["a card written through the namespace", "export const f = (tx) => tx.delete(schema.cards);"],
    ["a card written renamed from the namespace", "const table = schema.cards;"],
    ["the table under a second name", "const table = cards;"],
  ])("refuses %s outside the card verbs", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:2`]);
  });

  it("refuses the table imported under another name", () => {
    const body =
      'import { cards as c } from "@/db/schema";\nexport const f = (tx) => tx.delete(c);\n';
    expect(refusals({ [FILE]: body }, "cardWrite")).toEqual([`${FILE}:1`]);
  });

  it.each([
    ["a list of cards on something else", "const list = props.cards;"],
    ["a set that forgets one", "export const f = (seen, row) => seen.delete(row.cards);"],
    ["another module's cards", 'import { cards as list } from "@/lib/other";'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves a read alone", () => {
    expect(lint("export const f = (db) => db.select().from(cards);")).toEqual([]);
  });

  it.each([
    "src/db/boarding/readiness/card-review.ts",
    "src/features/certifications/card-restore.ts",
    "src/db/seed/nitrox.ts",
    "src/db/gear/nitrox.test.ts",
  ])("leaves %s alone", (file) => {
    expect(lint(UPDATE, file)).toEqual([]);
  });
});
