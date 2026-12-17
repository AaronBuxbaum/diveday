import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { diveSites, globalDiveSites } from "@/db/schema";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

/** The library's "Add to my sites" on a catalog template. */

import { signInAsPerson } from "@/test/harness";
import { importDiveSiteTemplateAction } from "./actions";

async function signedIn() {
  const { db, shop } = ctx;
  const personId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(personId);
  return { db, shop, back: shopPath(shop.slug, "dive-sites") };
}

function templateForm(templateId: string): FormData {
  const form = new FormData();
  form.set("templateId", templateId);
  return form;
}

describe("importDiveSiteTemplateAction", () => {
  it("copies the template into the session's shop and opens the new site", async () => {
    const { db, shop, back } = await signedIn();
    const [template] = await db.select({ id: globalDiveSites.id }).from(globalDiveSites).limit(1);
    if (!template) throw new Error("no catalog template seeded");
    const before = await db
      .select({ id: diveSites.id })
      .from(diveSites)
      .where(and(eq(diveSites.shopId, shop.id), isNull(diveSites.deletedAt)));

    const to = await redirectedTo(() => importDiveSiteTemplateAction(templateForm(template.id)));

    const after = await db
      .select({ id: diveSites.id })
      .from(diveSites)
      .where(and(eq(diveSites.shopId, shop.id), isNull(diveSites.deletedAt)));
    const added = after.filter((row) => !before.some((old) => old.id === row.id));
    expect(added).toHaveLength(1);
    expect(to).toBe(noticeUrl(`${back}/${added[0]?.id}`, "imported"));
  });

  it("lands back on the library, writing nothing, for a template the catalog does not hold", async () => {
    const { db, shop, back } = await signedIn();
    const count = async () =>
      (await db.select({ id: diveSites.id }).from(diveSites).where(eq(diveSites.shopId, shop.id)))
        .length;
    const before = await count();

    expect(
      await redirectedTo(() => importDiveSiteTemplateAction(templateForm(crypto.randomUUID()))),
    ).toBe(back);
    expect(await count()).toBe(before);
  });
});
