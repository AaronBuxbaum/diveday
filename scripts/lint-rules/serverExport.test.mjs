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
  door: publicDoor(z.string()),
  run: async (shopSlug) => go(await lookUp(shopSlug)),
});
export const d = defineTokenAnswer({ door: publicDoor(z.string()), run: async () => true });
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

  it("lets the files that run before sign-in write their actions by hand", () => {
    const files = [
      "src/app/sign-in/actions.ts",
      "src/app/email-sign-in/actions.ts",
      "src/app/forgot-password/actions.ts",
      "src/app/get-set-up/actions.ts",
      "src/app/onboard/actions.ts",
      "src/app/groups/actions.ts",
      "src/app/actions/set-locale.ts",
      "src/app/actions/passkeys.ts",
      "src/app/actions/demo.ts",
    ];
    expect(lint(Object.fromEntries(files.map((file) => [file, HAND_WRITTEN])))).toEqual([]);
    expect(lint({ "src/app/sign-in/other-actions.ts": HAND_WRITTEN })).toEqual([
      "src/app/sign-in/other-actions.ts:5",
    ]);
  });

  it.each([
    ["a slug parameter", "export async function a(shopSlug: string) {\n  void shopSlug;\n}"],
    [
      "a slug renamed while destructuring",
      "export async function a({ shopSlug: s }: { shopSlug: string }) {\n  void s;\n}",
    ],
    [
      "a slug inside a context object's type",
      "export const a = async (ctx: { shopSlug: string }) => {\n  void ctx;\n};",
    ],
  ])("still refuses %s in a file that runs before sign-in", (_name, body) => {
    expect(lint({ "src/app/sign-in/actions.ts": `"use server";\n\n${body}\n` })).toEqual([
      "src/app/sign-in/actions.ts:3",
    ]);
  });
});
