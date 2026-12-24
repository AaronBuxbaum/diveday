import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/records/new-prune.ts";
const IMPORTS = `import { includingRemoved, peopleWithRemoved, personRoles } from "@/db/schema";\n`;
const lint = (body, file = FILE) => refusals({ [file]: `${IMPORTS}${body}\n` }, "personDelete");

describe("personDelete", () => {
  it.each([
    [
      "a delete of a person",
      "export const f = (tx, id) => tx.delete(peopleWithRemoved).where(eq(peopleWithRemoved.id, id));",
    ],
    [
      "a delete of removed people too",
      "export const f = (tx) => tx.delete(includingRemoved(peopleWithRemoved));",
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:2`]);
  });

  it("refuses one in a database module", () => {
    expect(
      lint("export const f = (tx) => tx.delete(peopleWithRemoved);", "src/db/people/prune.ts"),
    ).toEqual(["src/db/people/prune.ts:2"]);
  });

  it("names anonymization in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: `${IMPORTS}export const f = (tx) => tx.delete(peopleWithRemoved);\n`,
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "personDelete");
    expect(refusal?.message).toMatch(/anonymizes the row in place/);
  });

  it.each([
    [
      "a delete of a person's role rows",
      "export const f = (tx, id) => tx.delete(personRoles).where(eq(personRoles.personId, id));",
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves the one file that takes back a record its own request made, and not its neighbour", () => {
    const body = "export const f = (tx) => tx.delete(peopleWithRemoved);";
    expect(lint(body, "src/db/people/take-back-unnamed-person.ts")).toEqual([]);
    expect(lint(body, "src/db/people/people.ts")).toEqual(["src/db/people/people.ts:2"]);
  });

  it("leaves a test's cleanup alone", () => {
    expect(
      lint(
        "export const f = (db) => db.delete(peopleWithRemoved);",
        "src/db/demo/demo-refresh.test.ts",
      ),
    ).toEqual([]);
  });
});
