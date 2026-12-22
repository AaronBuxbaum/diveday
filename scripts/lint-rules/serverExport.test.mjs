import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const HAND_WRITTEN = `"use server";

import { requireStaffSession } from "@/features/accounts/session";

export async function resendAction(formData: FormData) {
  const session = await requireStaffSession();
  void session.user.shopId;
  void formData;
}
`;

const DECLARED = `"use server";

import { z } from "zod";
import { defineAction, defineAnswer, land } from "@/features/platform/server-action";
import { defineTokenAction, defineTokenAnswer, go, publicDoor } from "@/features/platform/token-action";

async function lookUp(shopSlug: string) {
  return shopSlug;
}

export type Answer = { ok: boolean };
export interface Shape {
  ok: boolean;
}
export type { Other } from "./other";

export const a = defineAction({ gate: "staff", run: async (ctx) => land(ctx.path()) });
export const b = defineAnswer({ gate: "staff", run: async () => ({ ok: true }) });
export const c = defineTokenAction({
  door: publicDoor(z.string(), { limits: "nothing-to-guard" }),
  run: async (shopSlug) => go(await lookUp(shopSlug)),
});
export const d = defineTokenAnswer({ door: publicDoor(z.string(), { limits: "nothing-to-guard" }), run: async () => true });
`;

const lint = (files) => refusals(files, "serverExport");

describe("serverExport", () => {
  it("refuses a hand-written action in a use-server file", () => {
    expect(lint({ "src/app/actions/resend.ts": HAND_WRITTEN })).toEqual([
      "src/app/actions/resend.ts:5",
    ]);
  });

  it.each([
    ["an arrow", "export const act = async (formData: FormData) => formData;"],
    ["a function expression", "export const act = async function () {\n  return 1;\n};"],
    ["a declaration built by a helper", "export const act = staffAction({ run: async () => 1 });"],
    ["a re-export", 'export { act } from "./elsewhere";'],
    ["a default export", "export default async function act() {\n  return 1;\n}"],
    [
      "a slug-taking action",
      "export async function act(shopSlug: string) {\n  return shopSlug;\n}",
    ],
  ])("refuses %s", (_name, body) => {
    const file = "src/app/shop/[shopSlug]/x-actions.ts";
    expect(lint({ [file]: `"use server";\n\n${body}\n` })).toEqual([`${file}:3`]);
  });

  it("covers every action home, staff, link and public", () => {
    const files = [
      "src/app/actions/x.ts",
      "src/app/shop/[shopSlug]/x-actions.ts",
      "src/app/(token)/ready/[token]/actions.ts",
      "src/app/s/[shopSlug]/actions.ts",
      "src/features/x/actions.ts",
    ];
    expect(lint(Object.fromEntries(files.map((file) => [file, HAND_WRITTEN])))).toEqual(
      files.map((file) => `${file}:5`).sort(),
    );
  });

  it("passes the four declarations and types, and leaves other modules and tests alone", () => {
    expect(
      lint({
        "src/app/actions/declared.ts": DECLARED,
        "src/lib/x/paths.ts":
          "export async function path(shopSlug: string) {\n  return shopSlug;\n}\n",
        "src/app/actions/resend.test.ts": HAND_WRITTEN,
      }),
    ).toEqual([]);
  });

  const PUBLIC_FILES = [
    "src/app/sign-in/actions.ts",
    "src/app/email-sign-in/actions.ts",
    "src/app/forgot-password/actions.ts",
    "src/app/get-set-up/actions.ts",
    "src/app/onboard/actions.ts",
    "src/app/groups/actions.ts",
    "src/app/actions/set-locale.ts",
    "src/app/actions/passkeys.ts",
    "src/app/actions/demo.ts",
    "src/app/actions/sign-out.ts",
  ];
  const everyPublicFile = (source) =>
    lint(Object.fromEntries(PUBLIC_FILES.map((file) => [file, source])));

  it("lets a public declaration stand in the files that run with no session, and nowhere else", () => {
    const declared = `"use server";\n\nexport const act = definePublicAction({ limits: "nothing-to-guard", run });\nexport const ask = definePublicAnswer({ limits: "nothing-to-guard", run });\n`;
    expect(everyPublicFile(declared)).toEqual([]);
    const file = "src/app/shop/[shopSlug]/x-actions.ts";
    expect(lint({ [file]: declared })).toEqual([`${file}:3`, `${file}:4`]);
  });

  it("refuses a hand-written action even in a file that runs with no session", () => {
    expect(everyPublicFile(HAND_WRITTEN)).toEqual(PUBLIC_FILES.map((file) => `${file}:5`).sort());
  });

  it.each([
    ["a slug in its input", "async ({ shopSlug }) => shopSlug"],
    ["a slug renamed while destructuring", "async ({ shopSlug: s }) => s"],
    ["a slug in its tuple", "async ([shopSlug]) => shopSlug"],
    ["a slug in a function expression", "async function ({ shopSlug }) { return shopSlug; }"],
    ["a slug in a nested function", "async () => { function go(shopSlug) {} }"],
  ])("refuses a public declaration whose run takes %s", (_name, run) => {
    expect(
      lint({
        "src/app/sign-in/actions.ts": `"use server";\n\nexport const act = definePublicAction({ limits: "nothing-to-guard", run: ${run} });\n`,
      }),
    ).toEqual(["src/app/sign-in/actions.ts:3"]);
  });

  it("refuses a second, undeclared name riding on a declaration", () => {
    const file = "src/app/actions/riders.ts";
    const body = `"use server";\n\nexport const ok = defineAnswer({ run: async () => true }),\n  rider = async (fd) => fd;\n`;
    expect(refusals({ [file]: body }, "serverExport")).not.toEqual([]);
  });

  it("refuses a slug in a run written as a method, and in a second declarator", () => {
    const file = "src/app/sign-in/actions.ts";
    const method = "definePublicAnswer({ async run({ shopSlug }) { return shopSlug; } })";
    expect(lint({ [file]: `"use server";\n\nexport const act = ${method};\n` })).toEqual([
      `${file}:3`,
    ]);
    expect(
      lint({
        [file]: `"use server";\n\nexport const ok = definePublicAnswer({ run }),\n  act = ${method};\n`,
      }),
    ).toEqual([`${file}:4`]);
  });

  it("refuses a public declaration riding second on an export outside the listed files", () => {
    const body = `"use server";\n\nexport const ok = defineAnswer({ run }),\n  rider = definePublicAnswer({ run });\n`;
    const file = "src/app/actions/riders.ts";
    expect(lint({ [file]: body })).toEqual([`${file}:3`]);
    expect(lint({ "src/app/actions/demo.ts": body })).toEqual([]);
  });

  it.each([
    ["linkDoor", "{ door: linkDoor, run }"],
    ["a throttled link door", '{ door: throttledLinkDoor("x", limit, to), run }'],
    ["a door written by hand", "{ door: { bound, open }, run }"],
    ["a spread public door", "{ door: { ...publicDoor(bound, spec), open }, run }"],
    ["a door from a variable", "{ door, run }"],
    ["a whole spec from a variable", "spec"],
  ])("refuses a storefront action behind %s, and leaves link pages alone", (_name, spec) => {
    const body = `"use server";\n\nexport const act = defineTokenAction(${spec});\nexport const ask = defineTokenAnswer(${spec});\n`;
    for (const file of ["src/app/s/[shopSlug]/x/actions.ts", "src/app/actions/x.ts"]) {
      expect(lint({ [file]: body })).toEqual([`${file}:3`, `${file}:4`]);
    }
    expect(lint({ "src/app/(token)/ready/[token]/actions.ts": body })).toEqual([]);
  });

  it("leaves a destructured key that binds another name alone", () => {
    const body = `"use server";\n\nconst { defineAction: spec } = mine;\n`;
    expect(lint({ "src/app/actions/riders.ts": body })).toEqual([]);
  });

  it.each([
    ["a function", "async function defineAction(spec) {}"],
    ["a constant", "const definePublicAction = (spec) => spec.run;"],
    ["destructured", "const { defineAction } = mine;"],
    ["destructured under another key", "const { loose: definePublicAnswer } = mine;"],
    ["destructured with a default", "const { defineAnswer = loose } = mine;"],
    ["destructured from a nested object", "const { doors: { defineTokenAnswer } } = mine;"],
    ["taken from an array", "const [defineAction] = mine;"],
    ["a public door written by hand", "const publicDoor = (bound) => ({ bound });"],
    ["a public door from elsewhere", 'import { publicDoor } from "./mine";'],
    ["a rest binding", "const { ...defineAction } = mine;"],
    ["an import from elsewhere", 'import { defineAnswer } from "./mine";'],
    ["an alias", 'import { loose as defineTokenAction } from "./mine";'],
  ])("refuses a declaring function that is really %s", (_name, body) => {
    const file = "src/app/actions/riders.ts";
    expect(lint({ [file]: `"use server";\n\n${body}\n` })).toEqual([`${file}:3`]);
    expect(lint({ [file]: `${body}\n` })).toEqual([]);
  });
});
