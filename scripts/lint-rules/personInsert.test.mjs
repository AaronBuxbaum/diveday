import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/bookings/new-door.ts";
const IMPORTS = `import { peopleWithRemoved, personRoles } from "@/db/schema";\n`;
const lint = (body, file = FILE) => refusals({ [file]: `${IMPORTS}${body}\n` }, "personInsert");

describe("personInsert", () => {
  it("refuses a hand-written insert of a person", () => {
    expect(
      lint("export const f = (tx, shopId) => tx.insert(peopleWithRemoved).values({ shopId });"),
    ).toEqual([`${FILE}:2`]);
  });

  it("refuses one split across lines", () => {
    expect(
      lint(
        "export const f = (tx) =>\n  tx\n    .insert(\n      peopleWithRemoved,\n    )\n    .values({});",
      ),
    ).toEqual([`${FILE}:3`]);
  });

  it("names the door in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: `${IMPORTS}export const f = (tx) => tx.insert(peopleWithRemoved).values({});\n`,
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "personInsert");
    expect(refusal?.message).toMatch(
      /createPerson\(tx, \{ shopId, fullName, email, phone, origin, roles \}\)/,
    );
  });

  it("leaves the role rows alone", () => {
    expect(lint("export const f = (tx) => tx.insert(personRoles).values({});")).toEqual([]);
  });

  it.each([
    "src/db/people/people.ts",
    "src/db/seed/scenario.ts",
    "src/db/bookings/bookings-test-fixtures.ts",
    "src/test/shop-facts/divers.ts",
    "src/app/api/test/shop/route.ts",
    "src/features/bookings/new-door.test.ts",
  ])("leaves %s alone", (file) => {
    expect(lint("export const f = (tx) => tx.insert(peopleWithRemoved).values({});", file)).toEqual(
      [],
    );
  });
});
