import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/components/Nav.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "serverExport");

describe("serverExport reads a directive inside a function", () => {
  it.each([
    [
      "a function declaration",
      'export async function leave() {\n  "use server";\n  await signOut();\n}',
      `${FILE}:2`,
    ],
    [
      "an arrow inside a component",
      "export function Nav() {\n  const leave = async () => {\n    'use server';\n    await signOut();\n  };\n  return <form action={leave} />;\n}",
      `${FILE}:3`,
    ],
  ])("refuses one in %s", (_name, body, line) => {
    expect(lint(body)).toEqual([line]);
  });

  it("names the declaration in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: 'export async function leave() {\n  "use server";\n}\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "serverExport");
    expect(refusal?.message).toMatch(/defineAction/);
  });

  it.each([
    ["the words in a string", 'export const note = () => "use server";'],
    ["a client directive", 'export function X() {\n  "use client";\n  return null;\n}'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves the hand-written sign-out file alone", () => {
    const file = "src/components/sign-out-action.ts";
    expect(
      lint('"use server";\n\nexport async function signOutAction() {\n  redirect("/");\n}', file),
    ).toEqual([]);
  });

  it("refuses a second hand-written export beside the sign-out", () => {
    const file = "src/components/sign-out-action.ts";
    expect(
      lint(
        '"use server";\n\nexport async function signOutAction() {}\nexport async function wipe() {}',
        file,
      ),
    ).toEqual([`${file}:4`]);
  });
});
