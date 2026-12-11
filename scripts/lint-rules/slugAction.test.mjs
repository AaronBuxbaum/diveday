import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const STAFF_ACTION_ON_SESSION_ONLY = `"use server";

import { revalidatePath } from "next/cache";
import { requireStaffSession } from "@/features/accounts/session";

export async function resendAction(shopSlug: string, formData: FormData) {
  const session = await requireStaffSession();
  void session.user.shopId;
  void formData;
  revalidatePath(\`/shop/\${shopSlug}\`);
}
`;

describe("slugAction", () => {
  it("refuses a staff action that takes a slug and asks only requireStaffSession", () => {
    expect(
      refusals({ "src/app/actions/resend.ts": STAFF_ACTION_ON_SESSION_ONLY }, "slugAction"),
    ).toEqual(["src/app/actions/resend.ts:6"]);
  });

  it.each([
    [
      "an arrow function",
      "export const act = async (id: string, shopSlug: string) => `${id}${shopSlug}`;\n",
    ],
    [
      "a function expression",
      "export const act = async function (shopSlug: string) {\n  return shopSlug;\n};\n",
    ],
    [
      "a destructured slug",
      "export async function act({ shopSlug }: { shopSlug: string }) {\n  return shopSlug;\n}\n",
    ],
    [
      "a slug proved with requireShopSurface",
      'import { requireShopSurface } from "@/features/accounts/session";\nexport async function act(shopSlug: string) {\n  await requireShopSurface(shopSlug);\n}\n',
    ],
  ])("refuses %s", (_name, body) => {
    const file = "src/app/get-set-up/actions.ts";
    expect(refusals({ [file]: `"use server";\n\n${body}` }, "slugAction")).not.toEqual([]);
  });

  it("covers every action home, staff and public", () => {
    const files = [
      "src/app/actions/x.ts",
      "src/app/sign-in/actions.ts",
      "src/app/shop/[shopSlug]/x-actions.ts",
      "src/app/s/[shopSlug]/actions.ts",
      "src/features/x/actions.ts",
    ];
    expect(
      refusals(
        Object.fromEntries(files.map((file) => [file, STAFF_ACTION_ON_SESSION_ONLY])),
        "slugAction",
      ),
    ).toEqual(files.map((file) => `${file}:6`).sort());
  });

  it("leaves declarations, private helpers, other modules and tests alone", () => {
    const declared = `"use server";

import { z } from "zod";
import { defineTokenAction, go, publicDoor } from "@/features/platform/token-action";

async function lookUp(shopSlug: string) {
  return shopSlug;
}

export const act = defineTokenAction({
  door: publicDoor(z.string()),
  run: async (shopSlug) => go(await lookUp(shopSlug)),
});
`;
    expect(
      refusals(
        {
          "src/app/actions/declared.ts": declared,
          "src/lib/x/paths.ts": "export function path(shopSlug: string) {\n  return shopSlug;\n}\n",
          "src/app/actions/resend.test.ts": STAFF_ACTION_ON_SESSION_ONLY,
        },
        "slugAction",
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "a slug renamed while destructuring",
      "export async function a({ shopSlug: s }: { shopSlug: string }) {\n  void s;\n}",
    ],
    [
      "a slug inside a context object's type",
      "export async function a(ctx: { shopSlug: string }) {\n  void ctx;\n}",
    ],
  ])("refuses %s", (_name, body) => {
    expect(
      refusals({ "src/app/actions/x.ts": `"use server";\n\n${body}\n` }, "slugAction"),
    ).toEqual(["src/app/actions/x.ts:3"]);
  });
});
