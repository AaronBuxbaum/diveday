import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { waiverRecords } from "@/db/schema";
import { getCurrentWaiverTemplate } from "@/db/waivers/waivers";
import { isCompletedWaiverCurrent, isSampleRelease } from "@/lib/waivers/waivers";
import { seededShopContext } from "@/test/db";
import { waiverTemplateHistory } from "@/test/waiver-history";

/**
 * The demo shop's release has a history behind it (src/db/seed/waiver-versions.ts).
 * These are the invariants the rest of the seed rests on, not a restatement of
 * the row count: the *newest* version has to be the live one, and signatures
 * name the wording available when they were signed. Versions share
 * the same material generation, so an older wording remains current.
 */
describe("seeded waiver template history", () => {
  it("keeps superseded wordings on file behind the live release", async () => {
    const { db, shop } = await seededShopContext();

    const history = await waiverTemplateHistory(db, shop.id);
    expect(history.map((row) => row.version)).toEqual([3, 2, 1]);
    // Gapless and one title throughout: the title is immutable in the UI, so
    // every version of a shop's release carries the shop's own.
    expect(new Set(history.map((row) => row.title)).size).toBe(1);
    // Each version is a genuinely different wording — a history of identical
    // bodies would teach nothing and hide a copy/paste bug in the seed.
    expect(new Set(history.map((row) => row.body)).size).toBe(history.length);
    // Saved in version order, oldest first, so "Version 3, saved <date>" on the
    // template page reads as the most recent edit.
    const savedAt = [...history].reverse().map((row) => row.createdAt.getTime());
    expect(savedAt).toEqual([...savedAt].sort((a, b) => a - b));
  });

  it("makes the newest version the live one", async () => {
    const { db, shop } = await seededShopContext();
    const current = await getCurrentWaiverTemplate(db, shop.id);
    // 3, matching the [3, 2, 1] history asserted above.
    expect(current?.version).toBe(3);
    const [newest] = await waiverTemplateHistory(db, shop.id);
    expect(current?.id).toBe(newest?.id);
  });

  it("is in the shop's own words, not DiveDay's sample", async () => {
    // Fourth review, item 53: the demo opened Waivers on "Divers are signing
    // DiveDay's sample wording." on a shop presented as running.
    const { db, shop } = await seededShopContext();
    const current = await getCurrentWaiverTemplate(db, shop.id);
    expect(isSampleRelease(current?.body)).toBe(false);
  });

  it("releases the shop by name and vouches for the medical questionnaire it accompanies", async () => {
    // Layer r4-6 review: a release after counsel's pass names the entity it
    // releases, and states that the medical answers given beside it are true.
    const { db, shop } = await seededShopContext();
    const [current, ...superseded] = await waiverTemplateHistory(db, shop.id);
    expect(current?.body).toContain(
      `The answers I gave on the diver medical questionnaire that accompanies this release are true and complete, and I will tell ${shop.name} if they change.`,
    );
    expect(current?.body).toContain(`release and hold harmless ${shop.name}, its staff`);
    expect(current?.body).not.toContain("the dive shop");
    // The retired wordings stay generic: that is what made them retired.
    for (const row of superseded) expect(row.body).toContain("the dive shop");
  });

  it("leaves every seeded signature current against it, so no diver's release goes stale", async () => {
    // A non-material wording revision does not make an earlier signature stale.
    const { db, shop } = await seededShopContext();
    const current = await getCurrentWaiverTemplate(db, shop.id);
    if (!current) throw new Error("seeded waiver template missing");
    const templates = await waiverTemplateHistory(db, shop.id);

    const signed = await db.select().from(waiverRecords).where(eq(waiverRecords.shopId, shop.id));
    const completed = signed.filter((record) => record.status === "completed");
    expect(completed.length).toBeGreaterThan(0);
    for (const record of completed) {
      const template = templates.find((row) => row.id === record.templateId);
      if (!template || !record.signedAt) throw new Error("signed release missing its template");
      expect(template.createdAt <= record.signedAt).toBe(true);
      expect(record.templateVersion).toBe(template.version);
      expect(record.templateBody).toBe(template.body);
      expect(isCompletedWaiverCurrent(record, current.materialGeneration)).toBe(true);
    }
  });
});
