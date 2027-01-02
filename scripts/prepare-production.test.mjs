import { describe, expect, it } from "vitest";
import { STEPS, withoutRows } from "./prepare-production.mjs";

describe("preparing the production database", () => {
  it("checks the settings and the migrations before it migrates, and the stored keys after", () => {
    expect(STEPS.map(([, args]) => args.at(-1))).toEqual([
      "scripts/check-env.mjs",
      "scripts/check-migrations.mjs",
      "scripts/check-migration-graph.mjs",
      "db:migrate",
      "scripts/check-sealing-keys.ts",
    ]);
  });

  it("names what stopped a migration and never the row", () => {
    const printed = withoutRows(`error: new row for relation "people" violates check constraint
  code: '23514',
  detail: 'Failing row contains (2, jane@example.com, takes heart medication).',
  table: 'people',
  column: undefined,
  constraint: 'people_note_check',`);
    expect(printed).toContain("code 23514, table people, constraint people_note_check.");
    expect(printed).not.toMatch(/jane|heart/);
  });

  it("repeats nothing from an error it does not know", () => {
    expect(withoutRows("connect failed for jane@example.com")).not.toContain("jane");
  });
});
