import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { diveSites, globalDiveSites, globalDiveSiteVersions } from "@/db/schema";
import { DIVE_SITE_DIFFICULTIES, SITE_LIBRARY_GROUPS } from "@/lib/sites/dive-site-difficulty";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import {
  copyDiveSite,
  createDiveSite,
  createDiveSiteForForm,
  deleteDiveSite,
  diveSiteLibrarySize,
  editDiveSite,
  editDiveSiteForForm,
  getDiveSiteTemplateUpdate,
  groupSiteLibrary,
  importGlobalDiveSiteTemplate,
  listDiveSites,
  listDiveSitesPage,
  listGlobalDiveSiteTemplates,
  pullDiveSiteTemplateUpdates,
  SITE_EDIT_CONFLICT,
  SITE_NAME_TAKEN,
  shopSearchAnchor,
  undoDiveSiteTemplateUpdate,
} from "./dive-sites";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

describe("dive-site library", () => {
  /**
   * `dive_sites_shop_name_unique` is a hard (shop_id, name) index and an import
   * cannot choose its own name — it takes the template's. The seeded shop
   * already holds "Molasses Reef" imported at v1, which is the state every demo
   * shop ships in and the one the catalog re-offers that card in, so this is the
   * ordinary path rather than an edge case. Before `availableSiteName` the
   * insert raised an unhandled 23505 and the catalog's only action crashed the
   * page into its error boundary.
   */
  it("imports a catalog template beside a same-named site instead of violating the unique index", async () => {
    const { db, shop } = ctx;
    // By name, not "the first card": the catalog is a real library of Florida
    // sites ordered by slug now, and only this one collides with a site the
    // seeded shop already holds — which is the collision under test.
    const catalogEntry = (await listGlobalDiveSiteTemplates(db, { limit: 1000 })).templates.find(
      (row) => row.version.briefing.name === "Molasses Reef",
    );
    if (!catalogEntry) throw new Error("seed: no published Molasses Reef template");

    const first = await importGlobalDiveSiteTemplate(db, shop.id, catalogEntry.template.id);
    expect(first?.name).toBe("Molasses Reef 2");
    const second = await importGlobalDiveSiteTemplate(db, shop.id, catalogEntry.template.id);
    expect(second?.name).toBe("Molasses Reef 3");

    // Independent briefings, all still there — an import never overwrites the
    // copy a shop has already tailored.
    const molasses = (await listDiveSites(db, shop.id))
      .map((site) => site.name)
      .filter((name) => name.startsWith("Molasses Reef"));
    expect(molasses).toEqual(["Molasses Reef", "Molasses Reef 2", "Molasses Reef 3"]);
    expect(second?.sourceTemplateVersion).toBe(catalogEntry.version.version);
  });

  it("pulls a newer template revision without overwriting a local edit", async () => {
    const { db, shop } = ctx;
    const catalogEntry = (await listGlobalDiveSiteTemplates(db, { limit: 1000 })).templates.find(
      (row) => row.version.briefing.name === "Molasses Reef",
    );
    if (!catalogEntry) throw new Error("seed: no published Molasses Reef template");
    const imported = await importGlobalDiveSiteTemplate(db, shop.id, catalogEntry.template.id);
    if (!imported) throw new Error("expected a catalog copy");
    const published = catalogEntry.version.version;
    const next = published + 1;

    await db.insert(globalDiveSiteVersions).values({
      globalDiveSiteId: catalogEntry.template.id,
      version: next,
      briefing: {
        ...catalogEntry.version.briefing,
        description: "A newly expanded published briefing.",
      },
    });
    await db
      .update(globalDiveSites)
      .set({ currentVersion: next })
      .where(eq(globalDiveSites.id, catalogEntry.template.id));
    await db
      .update(diveSites)
      .set({ description: "Our local briefing for this boat." })
      .where(eq(diveSites.id, imported.id));

    const pending = await getDiveSiteTemplateUpdate(db, shop.id, imported.id);
    expect(pending?.currentVersion).toBe(published);
    expect(pending?.latestVersion).toBe(next);
    expect(pending?.diff.some((change) => change.field === "description")).toBe(true);

    const [beforePull] = await db.select().from(diveSites).where(eq(diveSites.id, imported.id));
    const result = await pullDiveSiteTemplateUpdates(
      db,
      shop.id,
      imported.id,
      "preserve-shop-edits",
    );
    expect(result.status).toBe("updated");
    const [updated] = await db.select().from(diveSites).where(eq(diveSites.id, imported.id));
    expect(updated?.sourceTemplateVersion).toBe(next);
    expect(updated?.description).toBe("Our local briefing for this boat.");
    // **A pull is a second writer of the prose the editor owns**, so it moves
    // the edit generation like any other. If it did not, a briefing opened
    // before the pull would silently revert it on its next save — the
    // two-tab overwrite, with the template pull as the second tab. Named by a
    // `security-reviewer` pass, not by a test.
    expect(updated?.rowVersion).toBe((beforePull?.rowVersion ?? 0) + 1);
    expect(
      await editDiveSiteForForm(
        db,
        shop.id,
        imported.id,
        { shopId: shop.id, name: updated?.name ?? "" },
        { expectedVersion: beforePull?.rowVersion ?? 0 },
      ),
    ).toBe(SITE_EDIT_CONFLICT);

    const undone = await undoDiveSiteTemplateUpdate(db, shop.id, imported.id);
    expect(undone.status).toBe("undone");
    const [restored] = await db.select().from(diveSites).where(eq(diveSites.id, imported.id));
    // Undo is a writer of the same prose too, so it moves the generation on
    // rather than back — a tab opened mid-pull must not be able to save over it.
    expect(restored?.rowVersion).toBeGreaterThan(updated?.rowVersion ?? 0);
    expect(restored?.sourceTemplateVersion).toBe(catalogEntry.version.version);
    expect(restored?.description).toBe("Our local briefing for this boat.");
    expect(restored?.templateUpdateUndo).toBeNull();
    expect((await undoDiveSiteTemplateUpdate(db, shop.id, imported.id)).status).toBe("unavailable");
  });

  /**
   * A production save of "Christ of the Abyss" threw the raw
   * 23505 out of the edit action: a 500 error page, and the whole briefing the
   * staffer had typed gone with it. The name is the one rule the form's parse
   * cannot check, so the database refuses it — and a refusal has to come back
   * as an answer the form can word, like every other one.
   */
  it("answers a name the shop already holds instead of throwing the unique violation", async () => {
    // A database of its own, not the file's shared transaction: the refusal is
    // the unique index answering, a violation aborts a wrapping transaction,
    // and every read after it would fail for that reason alone
    // (src/test/db.ts, "When NOT to use this").
    const { db, shop } = await seededShopContext();
    // A name off the shop's own library rather than a literal: the site the
    // production save collided with was one the shop had imported from the
    // catalog, which is how most of a shop's sites arrive.
    const [existing] = await listDiveSites(db, shop.id);
    if (!existing) throw new Error("seed: demo shop has no dive sites");

    expect(await createDiveSiteForForm(db, { shopId: shop.id, name: existing.name })).toBe(
      SITE_NAME_TAKEN,
    );

    const other = await createDiveSite(db, { shopId: shop.id, name: "Rename Me Reef" });
    expect(
      await editDiveSiteForForm(db, shop.id, other.id, { shopId: shop.id, name: existing.name }),
    ).toBe(SITE_NAME_TAKEN);
    // Refused, not half-applied: the site the staffer was editing is untouched.
    expect((await listDiveSites(db, shop.id)).find((s) => s.id === other.id)?.name).toBe(
      "Rename Me Reef",
    );
  });

  /**
   * The index does not exclude archived sites, so a name can be held by a row
   * that is nowhere in the staffer's library — which is why the refusal is
   * worded to mention them rather than sending someone hunting for a site they
   * cannot see.
   */
  // The refusal runs in a savepoint, so a caller's transaction
  // (here the file's shared one) is still usable after it.
  it("leaves a caller's transaction usable after a name clash", async () => {
    const { db, shop } = ctx;
    await createDiveSite(db, { shopId: shop.id, name: "Savepoint Shoal" });
    expect(await createDiveSiteForForm(db, { shopId: shop.id, name: "Savepoint Shoal" })).toBe(
      SITE_NAME_TAKEN,
    );
    const other = await createDiveSite(db, { shopId: shop.id, name: "Savepoint Spur" });
    expect(
      await editDiveSiteForForm(db, shop.id, other.id, {
        shopId: shop.id,
        name: "Savepoint Shoal",
      }),
    ).toBe(SITE_NAME_TAKEN);
    expect(
      (await listDiveSites(db, shop.id)).filter((site) => site.name.startsWith("Savepoint")),
    ).toHaveLength(2);
  });

  it("refuses a name an archived site still holds", async () => {
    const { db, shop } = ctx;
    const archived = await createDiveSite(db, { shopId: shop.id, name: "Retired Ledge" });
    await deleteDiveSite(db, shop.id, archived.id);
    // Gone from the library the staffer can see...
    expect((await listDiveSites(db, shop.id)).map((site) => site.name)).not.toContain(
      "Retired Ledge",
    );

    // ...and still holding its name, which is what the wording has to explain.
    expect(await createDiveSiteForForm(db, { shopId: shop.id, name: "Retired Ledge" })).toBe(
      SITE_NAME_TAKEN,
    );
  });

  it("keeps a tide station and preference through create and edit, and clears them on a blank", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, {
      shopId: shop.id,
      name: "Carysfort Wall",
      tideStationId: "8723583",
      tidePreference: "slack",
    });
    expect(site).toMatchObject({ tideStationId: "8723583", tidePreference: "slack" });
    const bare = await createDiveSite(db, { shopId: shop.id, name: "Quiet Ledge" });
    expect(bare).toMatchObject({ tideStationId: null, tidePreference: "any" });
    // The form posts "" for a cleared box; the row reads null.
    const cleared = await editDiveSite(db, shop.id, site.id, {
      shopId: shop.id,
      name: "Carysfort Wall",
      tideStationId: "",
    });
    expect(cleared).toMatchObject({ tideStationId: null, tidePreference: "any" });
  });

  /**
   * **A station acknowledgement answers one pairing, and dies with it**.
   *
   * The editor's distance prompt cannot be answered by moving the threshold:
   * Flower Garden Banks reads Galveston at about 190 km and is correct, and no
   * number both spares that and catches the Key Largo reef reading Vaca Key
   * eighty kilometres down the chain. So the shop ticks a box — and the whole
   * safety property of that box is that it cannot outlive the id it was ticked
   * for. A shop that acknowledged Galveston and then mistyped seven other
   * digits would otherwise have silenced the prompt on a pairing nobody has
   * ever looked at, which is worse than the nagging it replaced.
   */
  it("keeps a station acknowledgment only for the id it was given for", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, {
      shopId: shop.id,
      name: "Flower Garden Banks",
      forecastLatitude: 27.8783,
      forecastLongitude: -93.8158,
      tideStationId: "8771450",
      tideStationConfirmed: true,
    });
    expect(site).toMatchObject({ tideStationId: "8771450", tideStationConfirmed: true });

    // Re-saving the same pairing leaves the answer standing: nothing about the
    // question has changed, and a shop that has to re-tick on every edit is
    // back where it started.
    const resaved = await editDiveSite(db, shop.id, site.id, {
      shopId: shop.id,
      name: "Flower Garden Banks",
      tideStationId: "8771450",
      tideStationConfirmed: true,
    });
    expect(resaved).toMatchObject({ tideStationId: "8771450", tideStationConfirmed: true });

    // The id moves and the tick arrives with it in the same submission — the
    // typo case. The new pairing is unanswered.
    const mistyped = await editDiveSite(db, shop.id, site.id, {
      shopId: shop.id,
      name: "Flower Garden Banks",
      tideStationId: "8723970",
      tideStationConfirmed: true,
    });
    expect(mistyped).toMatchObject({ tideStationId: "8723970", tideStationConfirmed: false });

    // And the shop can take its answer back on a pairing that has not moved.
    const reconfirmed = await editDiveSite(db, shop.id, site.id, {
      shopId: shop.id,
      name: "Flower Garden Banks",
      tideStationId: "8723970",
      tideStationConfirmed: true,
    });
    expect(reconfirmed).toMatchObject({ tideStationConfirmed: true });
    const withdrawn = await editDiveSite(db, shop.id, site.id, {
      shopId: shop.id,
      name: "Flower Garden Banks",
      tideStationId: "8723970",
    });
    expect(withdrawn).toMatchObject({ tideStationConfirmed: false });
  });

  it("refuses to store an acknowledgment with no station to acknowledge", async () => {
    const { db, shop } = ctx;
    // A tick with no id suppresses nothing and would read in the CSV as an
    // answer to a question nobody put.
    const created = await createDiveSite(db, {
      shopId: shop.id,
      name: "Unstationed Ledge",
      tideStationConfirmed: true,
    });
    expect(created).toMatchObject({ tideStationId: null, tideStationConfirmed: false });

    const stationed = await createDiveSite(db, {
      shopId: shop.id,
      name: "Galveston Wall",
      tideStationId: "8771450",
      tideStationConfirmed: true,
    });
    // Clearing the station takes the answer with it: the briefing says nothing
    // about the tide any more, so there is nothing left to have meant.
    const cleared = await editDiveSite(db, shop.id, stationed.id, {
      shopId: shop.id,
      name: "Galveston Wall",
      tideStationId: "",
      tideStationConfirmed: true,
    });
    expect(cleared).toMatchObject({ tideStationId: null, tideStationConfirmed: false });
  });

  it("carries a station acknowledgment onto a copy, which copies the pairing whole", async () => {
    const { db, shop } = ctx;
    const source = await createDiveSite(db, {
      shopId: shop.id,
      name: "Stetson Bank",
      forecastLatitude: 28.1633,
      forecastLongitude: -94.3,
      tideStationId: "8771450",
      tideStationConfirmed: true,
    });
    const copy = await copyDiveSite(db, shop.id, source.id, "Stetson Bank copy");
    // Same coordinates, same station, same question — so the same answer. A
    // copy that dropped it would put the prompt back on a site nothing about
    // which has changed.
    expect(copy).toMatchObject({
      tideStationId: "8771450",
      tideStationConfirmed: true,
      forecastLatitude: 28.1633,
    });
  });

  it("keeps the full briefing and readiness gates through create and edit", async () => {
    const { db, shop } = ctx;

    const site = await createDiveSite(db, {
      shopId: shop.id,
      name: "Molasses North",
      difficultyLevel: "intermediate" as const,
      depthRange: "30–55 ft",
      currentNote: "Expect a gentle northbound drift.",
      divePlan: "Enter on the mooring and finish at the stern line.",
      landmarks: ["Old anchor", "Sandy swim-through"],
      minimumCertificationLevel: "advanced_open_water",
      requiredSpecialties: ["deep", "night"],
      requiresNitrox: true,
    });

    expect(site).toMatchObject({
      difficultyLevel: "intermediate" as const,
      depthRange: "30–55 ft",
      currentNote: "Expect a gentle northbound drift.",
      divePlan: "Enter on the mooring and finish at the stern line.",
      landmarks: ["Old anchor", "Sandy swim-through"],
      minimumCertificationLevel: "advanced_open_water",
      requiredSpecialties: ["deep", "night"],
      requiresNitrox: true,
    });

    const edited = await editDiveSite(db, shop.id, site.id, {
      shopId: shop.id,
      name: site.name,
      difficultyLevel: "advanced" as const,
      depthRange: "40–70 ft",
      currentNote: "Check the tide before departure.",
      divePlan: "Follow the reef edge and return along the mooring line.",
      landmarks: ["New anchor"],
      minimumCertificationLevel: "rescue",
      requiredSpecialties: ["wreck"],
      requiresNitrox: false,
    });

    expect(edited).toMatchObject({
      difficultyLevel: "advanced" as const,
      depthRange: "40–70 ft",
      landmarks: ["New anchor"],
      minimumCertificationLevel: "rescue",
      requiredSpecialties: ["wreck"],
      requiresNitrox: false,
    });
  });

  it("copies a site into an independent editable briefing", async () => {
    const { db, shop } = ctx;

    const original = await createDiveSite(db, {
      shopId: shop.id,
      name: "Carysfort Reef",
      forecastLatitude: 25.221,
      forecastLongitude: -80.214,
      marineLife: "Parrotfish, eagle rays",
      imageUrls: ["https://images.example/carysfort.jpg"],
    });
    const copy = await copyDiveSite(db, shop.id, original.id, "Carysfort Reef — private charter");

    expect(copy?.id).not.toBe(original.id);
    expect(copy?.name).toBe("Carysfort Reef — private charter");
    expect(copy?.imageUrls).toEqual(["https://images.example/carysfort.jpg"]);
    expect(copy?.forecastLatitude).toBe(25.221);
    expect(copy?.forecastLongitude).toBe(-80.214);
    expect((await listDiveSites(db, shop.id)).map((site) => site.name)).toContain(
      "Carysfort Reef — private charter",
    );
  });

  it("will not copy another shop's site", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, { shopId: shop.id, name: "Davis Ledge" });

    expect(
      await copyDiveSite(db, "00000000-0000-0000-0000-000000000000", site.id, "Nope"),
    ).toBeNull();
  });

  it("archives a site while keeping the briefing row intact", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, { shopId: shop.id, name: "Archive Point" });

    expect(await deleteDiveSite(db, shop.id, site.id)).toBe(true);
    expect((await listDiveSites(db, shop.id)).some((entry) => entry.id === site.id)).toBe(false);
    expect(await copyDiveSite(db, shop.id, site.id, "Should not copy")).toBeNull();
  });
});

/**
 * The library page reads through `listDiveSitesPage`, not `listDiveSites` — a
 * shop that has been running for years holds far more sites than one screen,
 * and before this the page rendered every one of them as a card with no way to
 * find anything. The e2e spec exercises the search band and the "no pager on a
 * single page" contract against the seeded library; the arithmetic below is
 * where paging at real volume is actually pinned down, because seeding 25 sites
 * into the demo shop just to make a pager appear would distort every other
 * surface that reads it.
 */
describe("the shop's search anchor", () => {
  /**
   * The address type-ahead has to send Amazon Location *some* geographic
   * anchor — it refuses a request carrying none — and a shop's own dive sites
   * are the only lat/lng this app stores for a shop.
   */
  it("is a dive site's forecast coordinate, as [longitude, latitude]", async () => {
    const { db, shop } = ctx;
    // Sorts first by name, so it is the one a stable anchor must pick.
    await createDiveSite(db, {
      shopId: shop.id,
      name: "AAA Anchor Reef",
      forecastLatitude: 25.0117,
      forecastLongitude: -80.4,
    });

    expect(await shopSearchAnchor(db, shop.id)).toEqual({
      longitude: -80.4,
      latitude: 25.0117,
    });
  });

  it("stays on the same site across calls, so a bias never wobbles mid-search", async () => {
    // A bias that moved between keystrokes would reshuffle a list the staffer
    // is part-way through reading.
    const { db, shop } = ctx;
    await createDiveSite(db, {
      shopId: shop.id,
      name: "AAA Anchor Reef",
      forecastLatitude: 25.0117,
      forecastLongitude: -80.4,
    });
    await createDiveSite(db, {
      shopId: shop.id,
      name: "AAB Second Reef",
      forecastLatitude: 18.3,
      forecastLongitude: -78.1,
    });

    const first = await shopSearchAnchor(db, shop.id);
    expect(await shopSearchAnchor(db, shop.id)).toEqual(first);
    expect(first).toEqual({ longitude: -80.4, latitude: 25.0117 });
  });

  it("skips a site that carries only one half of a coordinate", async () => {
    // Both columns are independently nullable, and half a coordinate is not a
    // position — biasing to longitude 0 would be a different ocean.
    const { db, shop } = ctx;
    for (const site of await listDiveSites(db, shop.id)) {
      await deleteDiveSite(db, shop.id, site.id);
    }
    await createDiveSite(db, {
      shopId: shop.id,
      name: "AAA Half A Coordinate",
      forecastLatitude: 25.0117,
    });

    expect(await shopSearchAnchor(db, shop.id)).toBeNull();
  });

  it("is null for a shop with no sited water yet, rather than an invented center", async () => {
    const { db, shop } = ctx;
    for (const site of await listDiveSites(db, shop.id)) {
      await deleteDiveSite(db, shop.id, site.id);
    }
    expect(await shopSearchAnchor(db, shop.id)).toBeNull();
  });
});

describe("dive-site library paging and search", () => {
  /** Names sort predictably so a page boundary is a fact, not a coincidence. */
  async function seedSites(
    db: Awaited<ReturnType<typeof seededShopContext>>["db"],
    shopId: string,
    count: number,
  ) {
    for (let index = 0; index < count; index += 1) {
      await createDiveSite(db, {
        shopId,
        name: `Paging Site ${String(index).padStart(3, "0")}`,
        locationName: index % 2 === 0 ? "North Wall" : "South Wall",
      });
    }
  }

  it("returns one page at a time with a stable order and an honest total", async () => {
    const { db, shop } = ctx;
    const seededTotal = (await listDiveSites(db, shop.id)).length;
    await seedSites(db, shop.id, 30);

    const first = await listDiveSitesPage(db, shop.id, {}, { pageSize: 10 });
    expect(first.rows).toHaveLength(10);
    expect(first.total).toBe(seededTotal + 30);
    expect(first.page).toBe(1);
    expect(first.pageCount).toBe(Math.ceil((seededTotal + 30) / 10));

    const second = await listDiveSitesPage(db, shop.id, {}, { page: 2, pageSize: 10 });
    expect(second.rows).toHaveLength(10);
    // No row lands on two pages and none is skipped between them.
    const firstIds = new Set(first.rows.map((site) => site.id));
    expect(second.rows.some((site) => firstIds.has(site.id))).toBe(false);

    // **Group-major, then name** — the library renders as a grouped ledger
    // (ADR 20260827-the-shops-shelves), so the order the query returns has to
    // put every beginner site before every intermediate one before every
    // advanced one, with the unrated tail last; otherwise a group heading
    // re-rendered on page 2 would be a *second* appearance of a group rather
    // than the continuation of it. Names sort within a group, not across the
    // library.
    const rank = (site: (typeof first.rows)[number]) =>
      site.difficultyLevel === null
        ? DIVE_SITE_DIFFICULTIES.length
        : DIVE_SITE_DIFFICULTIES.indexOf(site.difficultyLevel);
    const keys = [...first.rows, ...second.rows].map((site) => [rank(site), site.name] as const);
    expect(keys).toEqual([...keys].sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1], "en")));
  });

  it("clamps a page number that could never exist rather than handing the driver a bad offset", async () => {
    const { db, shop } = ctx;

    for (const requested of [0, -3, Number.NaN]) {
      const page = await listDiveSitesPage(db, shop.id, {}, { page: requested, pageSize: 5 });
      expect(page.page).toBe(1);
      expect(page.rows.length).toBeGreaterThan(0);
    }

    // Past the end lands on the last real page — it used to come back empty
    // under a "Page 999 of 4" heading that could not be true, which is exactly
    // the failure `offsetPage` exists to stop (ADR 20260803-one-pagination-model).
    const beyond = await listDiveSitesPage(db, shop.id, {}, { page: 999, pageSize: 5 });
    expect(beyond.total).toBeGreaterThan(0);
    expect(beyond.page).toBe(beyond.pageCount);
    expect(beyond.rows.length).toBeGreaterThan(0);
    const last = await listDiveSitesPage(db, shop.id, {}, { page: beyond.pageCount, pageSize: 5 });
    expect(beyond.rows.map((site) => site.id)).toEqual(last.rows.map((site) => site.id));
  });

  it("searches the name and the location, case-insensitively, and pages the matches", async () => {
    const { db, shop } = ctx;
    await seedSites(db, shop.id, 30);

    const byName = await listDiveSitesPage(db, shop.id, { query: "paging site 00" });
    expect(byName.total).toBe(10);
    expect(byName.rows.every((site) => site.name.startsWith("Paging Site 00"))).toBe(true);

    // A location match brings in sites whose *name* says nothing about it.
    const byLocation = await listDiveSitesPage(db, shop.id, { query: "north wall" });
    expect(byLocation.total).toBe(15);

    const paged = await listDiveSitesPage(
      db,
      shop.id,
      { query: "north wall" },
      { page: 2, pageSize: 10 },
    );
    expect(paged.rows).toHaveLength(5);
    expect(paged.pageCount).toBe(2);

    // A whitespace-only search is not a search.
    const blank = await listDiveSitesPage(db, shop.id, { query: "   " });
    expect(blank.total).toBe((await listDiveSites(db, shop.id)).length);

    expect((await listDiveSitesPage(db, shop.id, { query: "nowhere at all" })).total).toBe(0);
  });

  it("never shows one shop's sites to another, searching or paging", async () => {
    const { db, shop } = ctx;
    await createDiveSite(db, { shopId: shop.id, name: "Shared Name Ledge" });
    const stranger = "00000000-0000-0000-0000-000000000000";

    const searched = await listDiveSitesPage(db, stranger, { query: "Shared Name Ledge" });
    expect(searched.rows).toEqual([]);
    expect(searched.total).toBe(0);

    const unfiltered = await listDiveSitesPage(db, stranger);
    expect(unfiltered.rows).toEqual([]);
    expect(unfiltered.total).toBe(0);
    expect(await diveSiteLibrarySize(db, stranger)).toBe(0);
  });

  it("leaves deleted sites out of both the page and the count", async () => {
    const { db, shop } = ctx;
    const site = await createDiveSite(db, {
      shopId: shop.id,
      name: "Retired Ledge",
      locationName: "Old Anchorage",
      forecastLatitude: 25.1,
      forecastLongitude: -80.2,
    });
    const before = await diveSiteLibrarySize(db, shop.id);

    expect(await deleteDiveSite(db, shop.id, site.id)).toBe(true);
    expect(await diveSiteLibrarySize(db, shop.id)).toBe(before - 1);
    expect((await listDiveSitesPage(db, shop.id, { query: "Retired Ledge" })).total).toBe(0);
  });

  it("counts the whole library, not the page or the search that is showing", async () => {
    const { db, shop } = ctx;
    await seedSites(db, shop.id, 30);
    const size = await diveSiteLibrarySize(db, shop.id);
    const everything = await listDiveSites(db, shop.id);

    expect(size).toBe(everything.length);
    // The count is the one question the library page asks it — "is there
    // anything here at all?" — and it decides between the day-one empty state
    // and the searchable table. So it must not move when a search narrows the
    // table below it, or a shop whose search matched nothing would be shown
    // "start your first site" on top of its thirty.
    const narrowed = await listDiveSitesPage(db, shop.id, { query: "north wall" }, { pageSize: 5 });
    expect(narrowed.rows).toHaveLength(5);
    expect(await diveSiteLibrarySize(db, shop.id)).toBe(size);
  });
});

/**
 * The library's shelves — ADR 20260827-the-shops-shelves, the library pattern.
 * A pure re-file of rows the query already ordered, so these need no database.
 */
describe("the library's difficulty groups", () => {
  const row = (name: string, difficultyLevel: "beginner" | "intermediate" | "advanced" | null) =>
    ({ id: name, name, difficultyLevel }) as Parameters<typeof groupSiteLibrary>[0][number];

  it("runs easiest first with the unrated tail last, whatever order the rows arrive in", () => {
    const groups = groupSiteLibrary([
      row("Unwritten Ledge", null),
      row("Spiegel Grove", "advanced"),
      row("Molasses Reef", "beginner"),
      row("French Reef", "intermediate"),
    ]);
    expect(groups.map((group) => group.label)).toEqual([...SITE_LIBRARY_GROUPS]);
  });

  it("files a site the shop has not rated under unrated rather than guessing one", () => {
    // `siteFit`'s keyword sniff would happily call an unrated wall "demanding";
    // that is a *tone* read off prose written for another purpose, and it may
    // not place a site in a level the shop never chose.
    const [group] = groupSiteLibrary([row("Deep Unrated Wall", null)]);
    expect(group?.label).toBe("unrated");
    expect(group?.sites).toHaveLength(1);
  });

  it("renders no heading for a group nothing falls in", () => {
    const groups = groupSiteLibrary([row("Molasses Reef", "beginner")]);
    expect(groups.map((group) => group.label)).toEqual(["beginner"]);
  });
});
