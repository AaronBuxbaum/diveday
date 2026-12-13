import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { diveSites } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import {
  createDiveSite,
  deleteDiveSite,
  editDiveSite,
  editDiveSiteForForm,
  SITE_EDIT_CONFLICT,
} from "./dive-sites";

const ctx = fileScopedShopContext();

/**
 * **Two staffers with the same briefing open.**
 *
 * A site posts its *whole* page — twenty-odd fields, the landmark list, the
 * field guide, the route — so the second save does not overwrite one field
 * between them: it reverts every section to whatever the row held when that tab
 * opened. It used to do that silently.
 */
/**
 * **The shop's own note about running a site**.
 *
 * Two rules, and the second is the one a careless save would break: the stamp
 * moves only when the words do, and the note never reaches a diver.
 */
describe("a dive site's planning note", () => {
  async function noteContext() {
    const { db, shop } = ctx;
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("the seeded shop has no staff");
    const site = await createDiveSite(db, { shopId: shop.id, name: "Silted Entry Reef" });
    return { db, shop, site, personId: staff.person.id };
  }

  const rowFor = async (db: Awaited<ReturnType<typeof noteContext>>["db"], siteId: string) => {
    const [row] = await db.select().from(diveSites).where(eq(diveSites.id, siteId));
    return row;
  };

  it("stamps who noted it and when, on a save that changes the words", async () => {
    const { db, shop, site, personId } = await noteContext();
    await editDiveSite(db, shop.id, site.id, {
      shopId: shop.id,
      name: site.name,
      planningNote: { words: "  The entry silted up after the storm.  ", byPersonId: personId },
    });
    const row = await rowFor(db, site.id);
    expect(row?.planningNote).toBe("The entry silted up after the storm.");
    expect(row?.planningNoteAt).toBeInstanceOf(Date);
    expect(row?.planningNoteByPersonId).toBe(personId);
  });

  it("leaves the stamp where it was when the note comes back unchanged", async () => {
    // Re-saving a briefing must not refresh a note nobody re-thought, or the
    // ninety-day window would measure the last press of Save instead.
    const { db, shop, site, personId } = await noteContext();
    const note = { words: "The entry silted up after the storm.", byPersonId: personId };
    await editDiveSite(db, shop.id, site.id, {
      shopId: shop.id,
      name: site.name,
      planningNote: note,
    });
    const first = await rowFor(db, site.id);

    await editDiveSite(db, shop.id, site.id, {
      shopId: shop.id,
      name: site.name,
      currentNote: "Ripping on the flood.",
      planningNote: note,
    });
    const second = await rowFor(db, site.id);
    expect(second?.planningNoteAt).toEqual(first?.planningNoteAt);
    expect(second?.currentNote).toBe("Ripping on the flood.");
  });

  it("clears all three columns when the words are taken away", async () => {
    const { db, shop, site, personId } = await noteContext();
    await editDiveSite(db, shop.id, site.id, {
      shopId: shop.id,
      name: site.name,
      planningNote: { words: "Brief the swim-through first.", byPersonId: personId },
    });
    await editDiveSite(db, shop.id, site.id, {
      shopId: shop.id,
      name: site.name,
      planningNote: { words: "   ", byPersonId: personId },
    });
    const row = await rowFor(db, site.id);
    expect(row?.planningNote).toBeNull();
    expect(row?.planningNoteAt).toBeNull();
    expect(row?.planningNoteByPersonId).toBeNull();
  });

  it("leaves the note alone for a caller that does not manage it", async () => {
    // The CSV import and a template pull write briefings without ever seeing
    // this box, and neither may wipe what a colleague wrote.
    const { db, shop, site, personId } = await noteContext();
    await editDiveSite(db, shop.id, site.id, {
      shopId: shop.id,
      name: site.name,
      planningNote: { words: "Brief the swim-through first.", byPersonId: personId },
    });
    await editDiveSite(db, shop.id, site.id, { shopId: shop.id, name: site.name });
    expect((await rowFor(db, site.id))?.planningNote).toBe("Brief the swim-through first.");
  });
});

describe("a dive-site briefing saved from two tabs", () => {
  it("refuses the second save rather than reverting the first", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, { shopId: shop.id, name: "Two Tabs Reef" });
    const opened = site.rowVersion;

    const first = await editDiveSiteForForm(
      db,
      shop.id,
      site.id,
      { shopId: shop.id, name: "Two Tabs Reef", currentNote: "Ripping on the flood." },
      { expectedVersion: opened },
    );
    expect(first).not.toBe(SITE_EDIT_CONFLICT);

    // The second tab still holds the generation it opened with.
    expect(
      await editDiveSiteForForm(
        db,
        shop.id,
        site.id,
        { shopId: shop.id, name: "Two Tabs Reef" },
        { expectedVersion: opened },
      ),
    ).toBe(SITE_EDIT_CONFLICT);
    // Refused, not half-applied: the first writer's note is still on the row.
    const [after] = await db.select().from(diveSites).where(eq(diveSites.id, site.id));
    expect(after?.currentNote).toBe("Ripping on the flood.");
  });

  /**
   * **A row nobody has ever saved still has a generation, and it is zero.**
   * The first cut of this compared `updated_at` and fell back to `created_at`
   * for exactly this case — which is how it acquired a comparison that cannot
   * succeed on real Postgres, because `now()` keeps microseconds a JS `Date`
   * cannot hold and PGlite does not emit them. `NOT NULL DEFAULT 0` makes the
   * case ordinary and takes the clock out of it.
   */
  it("protects a site that has never been saved", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, { shopId: shop.id, name: "Never Saved Reef" });
    expect(site.rowVersion).toBe(0);

    await editDiveSiteForForm(
      db,
      shop.id,
      site.id,
      { shopId: shop.id, name: "Never Saved Reef" },
      { expectedVersion: 0 },
    );
    expect(
      await editDiveSiteForForm(
        db,
        shop.id,
        site.id,
        { shopId: shop.id, name: "Never Saved Reef" },
        { expectedVersion: 0 },
      ),
    ).toBe(SITE_EDIT_CONFLICT);
  });

  /**
   * A page rendered by the previous release sends no hidden field at all, and
   * the migration runs while that release is still serving (AGENTS.md's
   * expand/contract rule). Refusing those would break saves for as long as the
   * two overlap, so no information means allow.
   */
  it("allows a save that carries no generation at all", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, { shopId: shop.id, name: "Old Release Reef" });
    await editDiveSiteForForm(
      db,
      shop.id,
      site.id,
      { shopId: shop.id, name: "Old Release Reef", currentNote: "first" },
      { expectedVersion: 0 },
    );
    const written = await editDiveSiteForForm(db, shop.id, site.id, {
      shopId: shop.id,
      name: "Old Release Reef",
      currentNote: "second",
    });
    expect(written).not.toBe(SITE_EDIT_CONFLICT);
    expect(written).not.toBeNull();
  });

  /**
   * Another shop's site is *missing*, never a conflict. A conflict would be an
   * answer about a row the caller may not read, which is how a tenant boundary
   * turns into an existence oracle.
   */
  it("says missing rather than conflict for another shop's site", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, { shopId: shop.id, name: "Other Shop Reef" });
    expect(
      await editDiveSiteForForm(
        db,
        randomUUID(),
        site.id,
        { shopId: shop.id, name: "Other Shop Reef" },
        { expectedVersion: site.rowVersion },
      ),
    ).toBeNull();
  });

  /** A deleted site is gone to the editor, whatever generation the tab holds. */
  it("says missing rather than conflict for a deleted site", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, { shopId: shop.id, name: "Deleted Reef" });
    await deleteDiveSite(db, shop.id, site.id);
    expect(
      await editDiveSiteForForm(
        db,
        shop.id,
        site.id,
        { shopId: shop.id, name: "Deleted Reef" },
        { expectedVersion: site.rowVersion },
      ),
    ).toBeNull();
  });
});
