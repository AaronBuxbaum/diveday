import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { diveSites } from "@/db/schema";
import { getShopById, setShopDepthUnit } from "@/db/shop-setup/shops";
import { importGlobalDiveSiteTemplate } from "@/db/sites/dive-site-template-updates";
import { listGlobalDiveSiteTemplates } from "@/db/sites/dive-site-templates";
import { briefingInUnit } from "@/lib/sites/site-prose-units";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";

const ctx = fileScopedShopContext();

vi.mock("@/db/sites/dive-site-template-updates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/sites/dive-site-template-updates")>();
  return {
    ...actual,
    convertImportedSiteProseToUnit: vi.fn(actual.convertImportedSiteProseToUnit),
  };
});

import { signInAsPerson } from "@/test/harness";
import { insertShop } from "@/test/rows";
import { saveJuniorBuddyPolicyAction, saveUnitsAction } from "./shop-actions";

async function context() {
  const { db, shop } = ctx;
  return {
    db,
    shop,
    owner: await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL),
    captain: await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL),
  };
}

function unitsForm(values: { depthUnit?: string; temperatureUnit?: string; currency?: string }) {
  const formData = new FormData();
  formData.set("depthUnit", values.depthUnit ?? "feet");
  formData.set("temperatureUnit", values.temperatureUnit ?? "fahrenheit");
  if (values.currency !== undefined) formData.set("currency", values.currency);
  return formData;
}

async function unitsOf(db: AppDb, shopId: string) {
  const shop = await getShopById(db, shopId);
  if (!shop) throw new Error("seeded shop missing");
  return {
    depthUnit: shop.depthUnit,
    temperatureUnit: shop.temperatureUnit,
    currency: shop.currency,
  };
}

describe("teen buddy policy", () => {
  it("starts off, accepts an explicit owner choice, and refuses a captain or an invalid value", async () => {
    const { db, shop, owner, captain } = await context();
    expect((await getShopById(db, shop.id))?.requireAdultBuddyForTeens).toBe(false);
    const form = new FormData();
    form.set("juniorBuddy", "required");
    await signInAsPerson(captain);
    expect(await redirectedTo(() => saveJuniorBuddyPolicyAction(form))).toContain("not-authorized");
    expect((await getShopById(db, shop.id))?.requireAdultBuddyForTeens).toBe(false);
    await signInAsPerson(owner);
    expect(await redirectedTo(() => saveJuniorBuddyPolicyAction(form))).toContain(
      "junior-buddy-saved",
    );
    expect((await getShopById(db, shop.id))?.requireAdultBuddyForTeens).toBe(true);
    form.set("juniorBuddy", "anything");
    expect(await redirectedTo(() => saveJuniorBuddyPolicyAction(form))).toContain(
      "junior-buddy-invalid",
    );
    expect((await getShopById(db, shop.id))?.requireAdultBuddyForTeens).toBe(true);
  });
});

/**
 * **A depth-unit switch carries the catalog's words with it**, as
 * the settings action sees it: one transaction, one tenant, one authorization.
 */
describe("saving the depth unit and the catalog prose", () => {
  async function importedSiteInMeters(shopId: string) {
    const { db } = ctx;
    const withMeasures = (await listGlobalDiveSiteTemplates(db, { limit: 1000 })).templates.find(
      (row) =>
        JSON.stringify(briefingInUnit(row.version.briefing, "feet")) !==
        JSON.stringify(briefingInUnit(row.version.briefing, "meters")),
    );
    if (!withMeasures) throw new Error("seed: no catalog site names a measure");
    const site = await importGlobalDiveSiteTemplate(db, shopId, withMeasures.template.id);
    if (!site) throw new Error("expected a catalog copy");
    return site;
  }

  async function siteRow(id: string) {
    const [row] = await ctx.db.select().from(diveSites).where(eq(diveSites.id, id));
    if (!row) throw new Error("site missing");
    return row;
  }

  it("keeps the old unit when the prose conversion fails, so a retry still switches", async () => {
    const { db, shop, owner } = await context();
    await signInAsPerson(owner);
    await setShopDepthUnit(db, shop.id, "meters");
    try {
      const site = await importedSiteInMeters(shop.id);
      const { convertImportedSiteProseToUnit } = await import(
        "@/db/sites/dive-site-template-updates"
      );
      vi.mocked(convertImportedSiteProseToUnit).mockRejectedValueOnce(new Error("boom"));

      await expect(saveUnitsAction(unitsForm({}))).rejects.toThrow("boom");

      expect((await unitsOf(db, shop.id)).depthUnit).toBe("meters");
      expect((await siteRow(site.id)).description).toBe(site.description);
      const retry = await redirectedTo(() => saveUnitsAction(unitsForm({})));
      expect(retry).toContain("notice=units-saved");
      expect((await unitsOf(db, shop.id)).depthUnit).toBe("feet");
    } finally {
      await setShopDepthUnit(db, shop.id, "feet");
    }
  });

  it("never touches another shop's catalog sites when this shop switches", async () => {
    const { db, shop, owner } = await context();
    await signInAsPerson(owner);
    const other = await insertShop(db, { name: "Unit Neighbour", slug: "unit-neighbour" });
    await setShopDepthUnit(db, shop.id, "meters");
    try {
      const theirs = await importedSiteInMeters(other.id);
      const before = await siteRow(theirs.id);

      await redirectedTo(() => saveUnitsAction(unitsForm({})));

      const after = await siteRow(theirs.id);
      expect(after.rowVersion).toBe(before.rowVersion);
      expect(after.description).toBe(before.description);
      expect(after.landmarks).toEqual(before.landmarks);
    } finally {
      await setShopDepthUnit(db, shop.id, "feet");
    }
  });

  it("leaves the prose alone when a captain's post is refused", async () => {
    const { db, shop, captain } = await context();
    await signInAsPerson(captain);
    await setShopDepthUnit(db, shop.id, "meters");
    try {
      const site = await importedSiteInMeters(shop.id);
      const before = await siteRow(site.id);

      const to = await redirectedTo(() => saveUnitsAction(unitsForm({})));

      expect(to).toBe(`/shop/${shop.slug}/settings?notice=not-authorized`);
      expect((await unitsOf(db, shop.id)).depthUnit).toBe("meters");
      const after = await siteRow(site.id);
      expect(after.rowVersion).toBe(before.rowVersion);
      expect(after.description).toBe(before.description);
    } finally {
      await setShopDepthUnit(db, shop.id, "feet");
    }
  });

  it("counts the edited catalog sites a depth-unit switch left alone", async () => {
    const { db, shop, owner } = await context();
    await signInAsPerson(owner);
    await setShopDepthUnit(db, shop.id, "meters");
    const withMeasures = (await listGlobalDiveSiteTemplates(db, { limit: 1000 })).templates.find(
      (row) =>
        JSON.stringify(briefingInUnit(row.version.briefing, "feet")) !==
        JSON.stringify(briefingInUnit(row.version.briefing, "meters")),
    );
    if (!withMeasures) throw new Error("seed: no catalog site names a measure");
    const imported = await importGlobalDiveSiteTemplate(db, shop.id, withMeasures.template.id);
    if (!imported) throw new Error("expected a catalog copy");
    await db
      .update(diveSites)
      .set({ description: `${imported.description ?? ""} Our own words.` })
      .where(eq(diveSites.id, imported.id));

    const to = await redirectedTo(() => saveUnitsAction(unitsForm({})));

    expect(to).toMatch(
      new RegExp(
        `^/shop/${shop.slug}/settings\\?notice=units-saved-sites-left&saved=units&count=[1-9]`,
      ),
    );
    expect(to).toContain("from=meters");
    expect(decodeURIComponent(to ?? "")).toContain(imported.name);
  });
});
