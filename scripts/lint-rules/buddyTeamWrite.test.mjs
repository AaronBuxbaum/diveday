import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/boarding/quick-pair.ts";
const IMPORTS = `import { buddyTeamEvents, buddyTeamMembers } from "@/db/schema";\n`;
const lint = (body, file = FILE) => refusals({ [file]: `${IMPORTS}${body}\n` }, "buddyTeamWrite");

describe("buddyTeamWrite", () => {
  it.each([
    ["a member added", "export const f = (tx, row) => tx.insert(buddyTeamMembers).values(row);"],
    [
      "a member moved",
      "export const f = (tx) => tx.update(buddyTeamMembers).set({ teamId: null });",
    ],
    ["a member dropped", "export const f = (tx) => tx.delete(buddyTeamMembers);"],
    [
      "an event written by hand",
      "export const f = (tx, row) => tx.insert(buddyTeamEvents).values(row);",
    ],
    [
      "an event rewritten",
      "export const f = (tx) => tx.update(buddyTeamEvents).set({ action: null });",
    ],
    ["an event deleted", "export const f = (tx) => tx.delete(buddyTeamEvents);"],
    [
      "a member dropped through the namespace",
      "export const f = (tx) => tx.delete(schema.buddyTeamMembers);",
    ],
    [
      "an event written through the namespace",
      "export const f = (tx, row) => tx.insert(schema.buddyTeamEvents).values(row);",
    ],
    ["the members under a second name", "const table = buddyTeamMembers;"],
    ["the events under a second name", "const table = schema.buddyTeamEvents;"],
  ])("refuses %s outside the store", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:2`]);
  });

  it.each(["buddyTeamMembers", "buddyTeamEvents"])(
    "refuses %s imported as another name",
    (table) => {
      const body = `import { ${table} as t } from "@/db/schema";\nexport const f = (tx) => tx.delete(t);\n`;
      expect(refusals({ [FILE]: body }, "buddyTeamWrite")).toEqual([`${FILE}:1`]);
    },
  );

  it("names the store in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: `${IMPORTS}export const f = (tx) => tx.delete(buddyTeamMembers);\n`,
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "buddyTeamWrite");
    expect(refusal?.message).toMatch(/@\/db\/boarding\/buddy-teams/);
  });

  it("leaves a read alone", () => {
    expect(lint("export const f = (db) => db.select().from(buddyTeamMembers);")).toEqual([]);
  });

  it.each([
    "src/db/boarding/buddy-teams.ts",
    "src/db/seed/buddy-teams.ts",
    "src/db/boarding/buddy-teams.test.ts",
  ])("leaves %s alone", (file) => {
    expect(
      lint("export const f = (tx, row) => tx.insert(buddyTeamMembers).values(row);", file),
    ).toEqual([]);
  });
});
