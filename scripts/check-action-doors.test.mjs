import { describe, expect, it } from "vitest";
import { actionsWithNoDoor, compareDoors, DOORS } from "./check-action-doors.mjs";

const door = '"use server";\nimport { defineAction } from "@/features/platform/server-action";\n';

describe("actionsWithNoDoor", () => {
  it.each(Object.entries(DOORS))("accepts an action %s made", (name, module) => {
    expect(
      actionsWithNoDoor(
        `"use server";\nimport { other, ${name} } from "${module}";\nexport const act = ${name}({ run });\n`,
      ),
    ).toEqual([]);
  });

  it("accepts type arguments, an import over several lines, a leading comment and types", () => {
    expect(
      actionsWithNoDoor(
        '// Why.\n"use server";\nimport {\n  type Landing,\n  defineAction,\n} from "@/features/platform/server-action";\nexport type A = 1;\nexport interface B {}\nexport type { C } from "./c";\nexport const act = defineAction<Schema>({\n  run,\n});\n',
      ),
    ).toEqual([]);
  });

  it.each([
    ["a bare function", "export async function act(form: FormData) {}"],
    ["a bare arrow", "export const act = async () => {};"],
    ["another wrapper", "export const act = timed(defineAction({ run }));"],
    ["an action exported by name", "const act = defineAction({ run });\nexport { act };"],
    ["a re-export", 'export { act } from "./other";'],
    ["a star re-export", 'export * from "./other";'],
    ["a default export", "export default defineAction({ run });"],
    ["a constant", "export const LIMIT = 5;"],
  ])("refuses %s, even in a file that imports a declaring function", (_name, body) => {
    expect(actionsWithNoDoor(`${door}${body}\n`)).toHaveLength(1);
  });

  it("refuses a local or borrowed function of a declaring function's name", () => {
    const act = "export const act = defineAction({ run });\n";
    expect(
      actionsWithNoDoor(`"use server";\nconst defineAction = (spec) => spec.run;\n${act}`),
    ).toHaveLength(1);
    expect(
      actionsWithNoDoor(`"use server";\nimport { defineAction } from "./mine";\n${act}`),
    ).toHaveLength(1);
  });

  it("leaves a module with no directive alone", () => {
    expect(actionsWithNoDoor('export const words = "use server";\n')).toEqual([]);
  });
});

describe("compareDoors", () => {
  it("refuses a new undeclared action and a banked file that gains one, and lets a banked one stand", () => {
    expect(
      compareDoors({ "a.ts": 1, "b.ts": 2, "c.ts": 1 }, { "b.ts": 1, "c.ts": 1 }),
    ).toHaveLength(2);
  });
});
