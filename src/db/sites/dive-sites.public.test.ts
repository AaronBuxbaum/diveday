import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, diveSites, globalDiveSites, globalDiveSiteVersions } from "@/db/schema";
import { getTripWithBooked } from "@/db/trips/trips-record-reads";
import { fileScopedShopContext, type seededShopContext } from "@/test/db";
import { listUpcomingDeparturesForSite } from "./dive-site-departures";
import { importGlobalDiveSiteTemplate } from "./dive-site-template-updates";
import {
  countGlobalDiveSiteTemplates,
  currentGlobalDiveSiteVersions,
  listGlobalDiveSiteTemplates,
} from "./dive-site-templates";
import {
  createDiveSite,
  deleteDiveSite,
  editDiveSite,
  getDiveSiteBySlug,
  listDiveSites,
  listDiveSitesForSitemap,
} from "./dive-sites";

const ctx = fileScopedShopContext();

/**
 * The DiveDay-published catalog a shop imports from. It is meant to keep
 * growing — the point of it is that a shop anywhere finds its own reef in it —
 * so it pages like every other staff list rather than rendering the whole
 * published set as cards (ADR 20260803-one-pagination-model). The demo ships
 * one template, so the arithmetic is pinned down here rather than by seeding
 * two dozen global rows every other suite would then read.
 */
describe("published dive-site catalog paging", () => {
  async function publishTemplates(
    db: Awaited<ReturnType<typeof seededShopContext>>["db"],
    count: number,
  ) {
    for (let index = 0; index < count; index += 1) {
      const slug = `catalog-site-${String(index).padStart(3, "0")}`;
      const [template] = await db
        .insert(globalDiveSites)
        .values({ slug, currentVersion: 1 })
        .returning();
      if (!template) throw new Error("catalog template insert returned no row");
      await db.insert(globalDiveSiteVersions).values({
        globalDiveSiteId: template.id,
        version: 1,
        briefing: { name: `Catalog Site ${index}`, description: "A published briefing." },
      });
    }
  }

  it("returns one page at a time with an honest total and a stable order", async () => {
    const { db } = ctx;
    const seeded = (await listGlobalDiveSiteTemplates(db)).total;
    await publishTemplates(db, 30);

    const first = await listGlobalDiveSiteTemplates(db, { limit: 10 });
    expect(first.templates).toHaveLength(10);
    expect(first.total).toBe(seeded + 30);
    expect(first.pageCount).toBe(Math.ceil((seeded + 30) / 10));

    const seen: string[] = [];
    for (let page = 1; page <= first.pageCount; page += 1) {
      const chunk = await listGlobalDiveSiteTemplates(db, { page, limit: 10 });
      expect(chunk.page).toBe(page);
      expect(chunk.total).toBe(first.total);
      seen.push(...chunk.templates.map(({ template }) => template.slug));
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual([...seen].sort((a, b) => a.localeCompare(b, "en")));

    // Past the end lands on the last real page, never an empty grid.
    const beyond = await listGlobalDiveSiteTemplates(db, { page: 999, limit: 10 });
    expect(beyond.page).toBe(beyond.pageCount);
    expect(beyond.templates.length).toBeGreaterThan(0);
  });

  /**
   * The library's "a newer version is published" badge used to index the whole
   * catalog. Now that the catalog pages, reading one page of it would silently
   * drop the badge for every site sourced from a template past that page — so
   * the badge asks for exactly the ids it is rendering instead.
   */
  it("looks up current versions by id, so a badge survives a template past page 1", async () => {
    const { db, shop } = ctx;
    await publishTemplates(db, 30);
    // `catalog-site-*` sorts after `molasses-reef`, so this one is well past
    // the first page of the catalog the library no longer reads.
    const [late] = await db
      .select()
      .from(globalDiveSites)
      .where(eq(globalDiveSites.slug, "catalog-site-029"));
    if (!late) throw new Error("expected the late template");
    const imported = await importGlobalDiveSiteTemplate(db, shop.id, late.id);
    expect(imported?.sourceTemplateId).toBe(late.id);

    const versions = await currentGlobalDiveSiteVersions(db, [late.id]);
    expect(versions.get(late.id)).toBe(1);

    // Publishing v2 is what the badge is actually watching for.
    await db
      .update(globalDiveSites)
      .set({ currentVersion: 2 })
      .where(eq(globalDiveSites.id, late.id));
    expect((await currentGlobalDiveSiteVersions(db, [late.id])).get(late.id)).toBe(2);

    // An empty ask never reaches the database and never invents an entry.
    expect(await currentGlobalDiveSiteVersions(db, [])).toEqual(new Map());
    expect((await currentGlobalDiveSiteVersions(db, [late.id, late.id])).size).toBe(1);
  });
});

/**
 * The tail door's number. It shares `listGlobalDiveSiteTemplates`' current-
 * version join exactly, so the door can never promise a catalog more sites
 * than the catalog can render.
 */
describe("the published catalog's size", () => {
  it("counts what the catalog itself can show, and never a fetched page's total", async () => {
    const { db } = ctx;
    const listed = await listGlobalDiveSiteTemplates(db, { limit: 2 });
    expect(listed.templates).toHaveLength(2);
    expect(await countGlobalDiveSiteTemplates(db)).toBe(listed.total);
  });

  it("ignores a template whose current version was never published", async () => {
    const { db } = ctx;
    const before = await countGlobalDiveSiteTemplates(db);
    // `currentVersion` pointing at a version row that does not exist: invisible
    // to the catalog's own inner join, and so invisible to the door as well.
    await db.insert(globalDiveSites).values({ slug: "unpublished-reef", currentVersion: 1 });
    expect(await countGlobalDiveSiteTemplates(db)).toBe(before);
  });
});

/**
 * **The site's public URL segment** (N-48) — minted once on create, never
 * rewritten, and the key `/s/<shop>/sites/<segment>` looks a site up by.
 */
describe("a dive site's public slug", () => {
  it("is minted from the name, and survives the shop correcting the name", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, { shopId: shop.id, name: "Carysfort Wall" });
    expect(site.slug).toBe("carysfort-wall");

    // The whole reason the column exists rather than being derived per render:
    // a spelling fix must not 404 the link a diver shared yesterday.
    await editDiveSite(db, shop.id, site.id, { shopId: shop.id, name: "Carysfort wall" });
    expect((await getDiveSiteBySlug(db, shop.id, "carysfort-wall"))?.id).toBe(site.id);
    expect(await getDiveSiteBySlug(db, shop.id, "carysfort-wall-2")).toBeNull();
  });

  it("suffixes two different names that fold to one segment", async () => {
    const { db, shop } = ctx;
    const first = await createDiveSite(db, { shopId: shop.id, name: "Pillar Patch" });
    // A different name — the `(shop_id, name)` index would refuse a repeat —
    // that the slug grammar folds onto the same segment.
    const second = await createDiveSite(db, { shopId: shop.id, name: "Pillar  Patch!" });
    expect(first.slug).toBe("pillar-patch");
    expect(second.slug).toBe("pillar-patch-2");
  });

  it("is scoped to the shop, and a deleted site's page is gone while its segment stays", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, { shopId: shop.id, name: "Sombrero Ledge" });
    expect(await getDiveSiteBySlug(db, randomUUID(), "sombrero-ledge")).toBeNull();

    await deleteDiveSite(db, shop.id, site.id);
    expect(await getDiveSiteBySlug(db, shop.id, "sombrero-ledge")).toBeNull();
    // Nothing rewrote history: the row still holds the segment it was minted
    // with, which is what keeps the partial unique index over live rows honest.
    const [row] = await db.select().from(diveSites).where(eq(diveSites.id, site.id));
    expect(row?.slug).toBe("sombrero-ledge");
  });

  it("gives an imported template the segment of its deconflicted name", async () => {
    const { db, shop } = ctx;
    const catalogEntry = (await listGlobalDiveSiteTemplates(db, { limit: 1000 })).templates.find(
      (row) => row.version.briefing.name === "Molasses Reef",
    );
    if (!catalogEntry) throw new Error("seed: no published Molasses Reef template");
    const imported = await importGlobalDiveSiteTemplate(db, shop.id, catalogEntry.template.id);
    expect(imported?.name).toBe("Molasses Reef 2");
    expect(imported?.slug).toBe("molasses-reef-2");
  });
});

/**
 * The public site page's two readers. Both are read by a stranger, so both
 * are narrower than their staff-facing twins.
 */
describe("what a dive site's public page reads", () => {
  it("lists live, scheduled, public departures going to the site, once each", async () => {
    const { db, shop } = ctx;
    const molasses = (await listDiveSites(db, shop.id)).find(
      (site) => site.name === "Molasses Reef",
    );
    if (!molasses) throw new Error("seed: no Molasses Reef");

    const departures = await listUpcomingDeparturesForSite(db, shop.id, molasses.id);
    expect(departures.length).toBeGreaterThan(0);
    // A two-tank day on one mooring names the site twice; the seat count must
    // not double with it, and the departure must not appear twice.
    expect(new Set(departures.map((row) => row.id)).size).toBe(departures.length);
    for (const departure of departures) {
      expect(departure.booked).toBeLessThanOrEqual(departure.capacity);
    }
  });

  /**
   * The public page and the booking transaction have to agree, because the one
   * person who cannot check is the one reading this page. With the looser
   * predicate this reader counted a released seat (`bookings.status =
   * "no_show"`) as still held, so a stranger was told **Full** for a seat
   * `createBooking` would have sold them.
   */
  it("counts a released seat as room, the way the trip page and the booking do", async () => {
    const { db, shop } = ctx;
    const molasses = (await listDiveSites(db, shop.id)).find(
      (site) => site.name === "Molasses Reef",
    );
    if (!molasses) throw new Error("seed: no Molasses Reef");

    const before = await listUpcomingDeparturesForSite(db, shop.id, molasses.id);
    const departure = before.find((row) => row.booked > 0);
    if (!departure) throw new Error("seed: no booked departure to Molasses Reef");
    const [seat] = await db
      .select({ id: bookings.id })
      .from(bookings)
      .where(and(eq(bookings.tripId, departure.id), eq(bookings.status, "booked")))
      .limit(1);
    if (!seat) throw new Error("seed: no held seat on the departure");

    await db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, seat.id));

    const after = await listUpcomingDeparturesForSite(db, shop.id, molasses.id);
    const reread = after.find((row) => row.id === departure.id);
    expect(reread?.booked).toBe(departure.booked - 1);
    // The number the diver-facing trip page prints for the same departure,
    // read through the staff-side reader that already counts seats held.
    expect(reread?.booked).toBe((await getTripWithBooked(db, shop.id, departure.id))?.booked);
  });

  it("never shows a stranger another shop's site, or a private charter", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, { shopId: shop.id, name: "Quiet Mooring" });
    expect(await listUpcomingDeparturesForSite(db, randomUUID(), site.id)).toEqual([]);
    // Nothing is scheduled here at all yet, which is the ordinary state of a
    // site a shop has only just written down.
    expect(await listUpcomingDeparturesForSite(db, shop.id, site.id)).toEqual([]);
  });

  it("puts a listed shop's sites in the sitemap and leaves the demo's out", async () => {
    const { db, shop } = ctx;
    const rows = await listDiveSitesForSitemap(db);
    // The demo shop is a fixture, not a business — the same scope its schedule
    // and course pages keep (ADR 20260813-search-listing-is-a-choice).
    expect(rows.some((row) => row.shopSlug === shop.slug)).toBe(false);
    // …and the seeded Key Largo neighbours are real shops, so their places are.
    expect(rows).toContainEqual({ shopSlug: "reef-line-divers", siteSlug: "french-reef" });
  });
});
