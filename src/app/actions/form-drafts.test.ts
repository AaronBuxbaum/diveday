// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { DiveDaySession } from "@/db/accounts/auth";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { readFormDraft, recordFormDraft } from "@/features/platform/form-drafts";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { insertPerson, insertShop, insertUserAccount } from "@/test/rows";
import { staffSession } from "@/test/staff-session";
import { bindFormDraft } from "./form-draft-props";

const ctx = fileScopedShopContext();

async function signInWith(identity: DiveDaySession) {
  const shop = await getShopBySlug(ctx.db, identity.user.shopSlug);
  if (!shop) throw new Error("the signed-in shop is missing");
  const { session } = await signInAsPerson(identity.user.personId, { db: ctx.db, shop });
  session.user.sessionId = identity.user.sessionId;
}

function actionsFrom(origin: DiveDaySession) {
  return bindFormDraft(origin.user).actions;
}

async function identities(otherShop: boolean) {
  const { db, shop } = ctx;
  const secondShop = otherShop
    ? await insertShop(db, { name: "Second desk", slug: "draft-other-shop" })
    : shop;
  const first = await insertPerson(db, shop.id, { fullName: "First staff", roles: ["captain"] });
  const second = await insertPerson(db, secondShop.id, {
    fullName: "Second staff",
    roles: ["captain"],
  });
  await insertUserAccount(db, first.id, { email: "first-staff@example.invalid" });
  await insertUserAccount(db, second.id, { email: "second-staff@example.invalid" });
  const origin = staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: first.id });
  const replacement = staffSession({
    shopId: secondShop.id,
    shopSlug: secondShop.slug,
    personId: second.id,
  });
  origin.user.sessionId = "first-session";
  replacement.user.sessionId = "second-session";
  return { origin, replacement };
}

describe("draft originating identity", () => {
  it.each([false, true])(
    "a queued save never copies old input to a replacement account (other shop: %s)",
    async (otherShop) => {
      const { origin, replacement } = await identities(otherShop);
      const actions = actionsFrom(origin);
      await signInWith(origin);
      await actions.save("new_diver", [["fullName", "First saved input"]]);
      await recordFormDraft(ctx.db, {
        shopId: replacement.user.shopId,
        personId: replacement.user.personId,
        form: "new_diver",
        fields: [["fullName", "Replacement staff's own draft"]],
      });
      let release = () => {};
      const pendingResponse = new Promise<void>((resolve) => {
        release = resolve;
      });
      const queuedSave = pendingResponse.then(() =>
        actions.save("new_diver", [["fullName", "Old form's final input"]]),
      );
      await signInWith(replacement);
      release();
      await queuedSave;
      expect(
        (
          await readFormDraft(
            ctx.db,
            replacement.user.shopId,
            replacement.user.personId,
            "new_diver",
          )
        )?.fields,
      ).toEqual({ fullName: "Replacement staff's own draft" });
      expect(
        (await readFormDraft(ctx.db, origin.user.shopId, origin.user.personId, "new_diver"))
          ?.fields,
      ).toEqual({ fullName: "First saved input" });
    },
  );

  it("a delayed Start over never discards the replacement account's draft", async () => {
    const { origin, replacement } = await identities(true);
    const actions = actionsFrom(origin);
    await signInWith(origin);
    await actions.save("new_diver", [["fullName", "First saved input"]]);
    await recordFormDraft(ctx.db, {
      shopId: replacement.user.shopId,
      personId: replacement.user.personId,
      form: "new_diver",
      fields: [["fullName", "Replacement staff's own draft"]],
    });
    await signInWith(replacement);
    await actions.discard("new_diver");
    expect(
      (await readFormDraft(ctx.db, replacement.user.shopId, replacement.user.personId, "new_diver"))
        ?.fields,
    ).toEqual({ fullName: "Replacement staff's own draft" });
  });

  it("an old form cannot write or discard after the same person signs in with a new session", async () => {
    const { origin } = await identities(false);
    const actions = actionsFrom(origin);
    await signInWith(origin);
    await actions.save("new_diver", [["fullName", "First saved input"]]);
    await signInWith({ user: { ...origin.user, sessionId: "replacement-session" } });
    await actions.save("new_diver", [["fullName", "Stale form input"]]);
    await actions.discard("new_diver");
    expect(
      (await readFormDraft(ctx.db, origin.user.shopId, origin.user.personId, "new_diver"))?.fields,
    ).toEqual({ fullName: "First saved input" });
  });

  it("a matching originating session can save filtered fields and discard its own draft", async () => {
    const { origin } = await identities(false);
    const actions = actionsFrom(origin);
    await signInWith(origin);
    await actions.save("new_diver", [
      ["fullName", "Allowed name"],
      ["cardNumber", "4242"],
      ["medicalAnswer", "No"],
    ]);
    expect(
      (await readFormDraft(ctx.db, origin.user.shopId, origin.user.personId, "new_diver"))?.fields,
    ).toEqual({ fullName: "Allowed name" });
    await actions.discard("new_diver");
    expect(
      await readFormDraft(ctx.db, origin.user.shopId, origin.user.personId, "new_diver"),
    ).toBeNull();
  });
});
