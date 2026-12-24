import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { loadShopExportBundleInput } from "@/db/export";
import { diveSites, peopleWithRemoved } from "@/db/schema/index";
import { diveSitePhotoUrlsHeldByShop } from "@/db/sites/dive-site-photos";
import { listDiveSites } from "@/db/sites/dive-sites";
import { buildCsv } from "@/lib/records/export";
import { MAX_IMPORT_BYTES, MAX_IMPORT_CELL_LENGTH, MAX_IMPORT_ROWS } from "@/lib/records/import";
import { DIVE_SITE_LANDMARK_KINDS, type DiveSiteLandmark } from "@/lib/sites/dive-site-landmarks";
import { MAX_ROUTE_POINTS } from "@/lib/sites/dive-site-route";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext, unseededTestDb } from "@/test/db";
import { insertDiveSite, insertPerson, insertShop } from "@/test/rows";
import { DIVE_SITE_IMPORT_COLUMNS, prepareDiveSiteImport } from "./dive-site-import.rules";
import { commitDiveSiteImport } from "./dive-site-import.store";
import { exportedDiveSitesCsv } from "./dive-site-import.store.test-support";

function shapedLandmarks(
  row: ReturnType<typeof prepareDiveSiteImport>["rows"][number] | undefined,
): DiveSiteLandmark[] {
  return row?.landmarks ?? [];
}

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

describe("the dive-site importer", () => {
  /**
   * **The assertion the whole file hangs off.** The parser's column list is
   * written out rather than derived from the export, on purpose — the two live
   * in different modules and a restore that silently tracked a writer it could
   * not actually read back is the failure the list exists to make loud. So this
   * compares them against the real bundle: a column added to `dive_sites.csv`
   * without teaching the importer about it turns this red rather than
   * disappearing out of somebody's library.
   */
  it("knows every column the export writes, in the order it writes them", async () => {
    const { db, shop } = ctx;
    const bundle = await loadShopExportBundleInput(db, shop.id);
    const table = bundle?.tables.find((candidate) => candidate.file === "dive_sites.csv");
    expect(table?.header).toEqual([...DIVE_SITE_IMPORT_COLUMNS]);
  });

  /**
   * The round trip the export's comments described for months and nothing could
   * perform: the shop's own file, read straight back into the shop it came
   * from. Every row matches on its id, so nothing is created and nothing is
   * renamed.
   */
  it("reads a shop's own bundle back onto the sites it came from", async () => {
    const { db, shop } = ctx;
    const before = await listDiveSites(db, shop.id);
    expect(before.length).toBeGreaterThan(0);

    const prepared = prepareDiveSiteImport(
      await exportedDiveSitesCsv(db, shop.id),
      await diveSitePhotoUrlsHeldByShop(db, shop.id),
    );
    expect(prepared.fatal).toBeNull();
    expect(prepared.rows.flatMap((row) => row.issues)).toEqual([]);

    const summary = await commitDiveSiteImport(
      db,
      shop.id,
      prepared,
      await anyStaffPersonId(db, shop.id),
    );
    expect(summary.created).toBe(0);
    expect(summary.skipped).toEqual([]);
    expect(summary.updated).toBe(prepared.rows.length);

    const after = await listDiveSites(db, shop.id);
    // Same sites, same ids, same names — a restore that quietly minted a
    // second copy of the library would show here first.
    expect(after.map((site) => site.id).sort()).toEqual(before.map((site) => site.id).sort());
    const named = new Map(after.map((site) => [site.id, site] as const));
    for (const site of before) {
      const restored = named.get(site.id);
      expect(restored?.name).toBe(site.name);
      expect(restored?.slug).toBe(site.slug);
      expect(restored?.description).toBe(site.description);
      expect(restored?.maxDepthMeters).toBe(site.maxDepthMeters);
      expect(restored?.depthMinMeters).toBe(site.depthMinMeters);
      expect(restored?.difficultyLevel).toBe(site.difficultyLevel);
      expect(restored?.requiredSpecialties).toEqual(site.requiredSpecialties);
      expect(restored?.routePoints).toEqual(site.routePoints);
      expect(restored?.landmarks).toEqual(site.landmarks);
      expect(restored?.imageUrls).toEqual(site.imageUrls);
    }
  });

  /**
   * **Restoring into a shop that is not the one the bundle came from** — the
   * case the ids cannot carry. Nothing matches by id, so the names do the work,
   * and the sites are created rather than adopted: an id from another shop's
   * library must never be written here.
   */
  it("creates the library in a shop the bundle did not come from", async () => {
    const source = ctx;
    const csv = await exportedDiveSitesCsv(source.db, source.shop.id);
    const expected = await listDiveSites(source.db, source.shop.id);

    const target = await bareShopContext("import-target");

    const prepared = prepareDiveSiteImport(csv);
    const summary = await commitDiveSiteImport(target.db, target.shop.id, prepared, target.staffId);
    expect(summary.skipped).toEqual([]);
    expect(summary.created).toBe(prepared.rows.length);

    const restored = await listDiveSites(target.db, target.shop.id);
    expect(restored.map((site) => site.name).sort()).toEqual(
      expected.map((site) => site.name).sort(),
    );
    // Fresh ids, and every row belongs to the shop that ran the import.
    const sourceIds = new Set(expected.map((site) => site.id));
    for (const site of restored) {
      expect(sourceIds.has(site.id)).toBe(false);
      expect(site.shopId).toBe(target.shop.id);
    }
  });

  /**
   * **The tide acknowledgement is about one pairing**. A file can
   * claim it; only the row that already holds that station id keeps it. On a
   * site being created there is no such row, so the claim is always dropped —
   * which is the rule `confirmedStationWrite` states, inherited here rather
   * than restated.
   */
  it("refuses a tide acknowledgment for a station the site does not already hold", async () => {
    const { db, shop, staffId } = await bareShopContext("import-tide");
    const csv = buildCsv(
      [...DIVE_SITE_IMPORT_COLUMNS],
      [
        DIVE_SITE_IMPORT_COLUMNS.map((column) =>
          column === "name"
            ? "Tide Test Reef"
            : column === "tide_station_id"
              ? "8724580"
              : column === "tide_station_confirmed"
                ? "true"
                : null,
        ),
      ],
    );
    expect(
      (await commitDiveSiteImport(db, shop.id, prepareDiveSiteImport(csv), staffId)).created,
    ).toBe(1);

    const [created] = await db
      .select()
      .from(diveSites)
      .where(and(eq(diveSites.shopId, shop.id), eq(diveSites.name, "Tide Test Reef")));
    expect(created?.tideStationId).toBe("8724580");
    expect(created?.tideStationConfirmed).toBe(false);

    // Second pass over the same file: now the row does hold that station, so
    // the same claim is honoured. Same bytes, different answer, and the
    // difference is the pairing rather than the file.
    await commitDiveSiteImport(db, shop.id, prepareDiveSiteImport(csv), staffId);
    const [again] = await db
      .select()
      .from(diveSites)
      .where(and(eq(diveSites.shopId, shop.id), eq(diveSites.name, "Tide Test Reef")));
    expect(again?.tideStationConfirmed).toBe(true);
  });

  /**
   * **An unrecognised column refuses the file.** This reads DiveDay's own
   * export, so there is nothing to guess: a column this parser does not know is
   * either one a later DiveDay wrote and this one would silently drop, or one
   * the shop added by hand and this one would silently ignore. Both are a
   * restore that quietly loses a fact.
   */
  it("refuses a file carrying a column it does not know, and names it", () => {
    const prepared = prepareDiveSiteImport("name,description,house_reef_rating\nMolasses,,5\n");
    expect(prepared.fatal).toBe("unknown_columns");
    expect(prepared.rows).toEqual([]);
  });

  /**
   * **The cell that reaches a public page**.
   *
   * `DiveSiteMap` reads `routePoints` straight off the row from the diver's
   * trip page, and `routeFocus` does `Math.min(...xs)` — so a route of a
   * hundred thousand waypoints is a `RangeError` on an unauthenticated page,
   * on every request, until somebody notices. `parseRoutePoints` caps at
   * `MAX_ROUTE_POINTS` and clamps each coordinate, and its own docblock names
   * the import as a caller; the first draft of this parser re-derived the shape
   * check and dropped every one of those bounds.
   *
   * Refused rather than truncated: a route the file drew and this stored half
   * of is a line over the wrong water, which is a briefing saying something
   * false instead of saying nothing.
   */
  it("refuses a route with more waypoints than the map can hold", () => {
    const flood = JSON.stringify(
      Array.from({ length: MAX_ROUTE_POINTS + 1 }, (_, index) => ({ x: index % 100, y: 5 })),
    );
    const row = prepareDiveSiteImport(
      buildCsv(
        [...DIVE_SITE_IMPORT_COLUMNS],
        [
          DIVE_SITE_IMPORT_COLUMNS.map((column) =>
            column === "name" ? "Flooded Route" : column === "route_points" ? flood : null,
          ),
        ],
      ),
    ).rows[0];
    expect(row?.issues).toContain("invalid_route_points");
    expect(row?.routePoints ?? []).toHaveLength(MAX_ROUTE_POINTS);
  });

  /**
   * The shallow end is half of a range: the row's CHECK needs the deep end
   * beside it and refuses one below zero or deeper than it, so the importer
   * names the row instead of failing the whole file at the database.
   */
  it("refuses a shallow end without a deeper maximum, or deeper than it", () => {
    const depthRow = (min: string | null, max: string | null) =>
      prepareDiveSiteImport(
        buildCsv(
          [...DIVE_SITE_IMPORT_COLUMNS],
          [
            DIVE_SITE_IMPORT_COLUMNS.map((column) =>
              column === "name"
                ? "Depth Row"
                : column === "depth_min_meters"
                  ? min
                  : column === "max_depth_meters"
                    ? max
                    : null,
            ),
          ],
        ),
      ).rows[0];
    expect(depthRow("6", "18")?.issues).toEqual([]);
    expect(depthRow("6", "18")?.depthMinMeters).toBe(6);
    expect(depthRow("18", "18")?.issues).toEqual([]);
    expect(depthRow("20", "18")?.issues).toContain("invalid_min_depth");
    expect(depthRow("6", null)?.issues).toContain("invalid_min_depth");
    expect(depthRow("-1", "18")?.issues).toContain("invalid_min_depth");
  });

  /**
   * **Snorkel suitable is said, or not said** (domain review A6, security X6):
   * only an explicit yes or no sets it. Anything else, a typo or "maybe",
   * reads as not said, never as "no" — a guessed no would hide the site from
   * snorkel planning, and a guessed yes is a safety claim nobody made.
   */
  it("reads snorkel_suitable as yes, no, or not said", () => {
    const parse = (value: string) =>
      prepareDiveSiteImport(`name,snorkel_suitable\nSite,${value}\n`).rows[0]?.snorkelSuitable;
    expect(parse("yes")).toBe(true);
    expect(parse("TRUE")).toBe(true);
    expect(parse("no")).toBe(false);
    expect(parse("false")).toBe(false);
    expect(parse("0")).toBe(false);
    expect(parse("maybe")).toBeNull();
    expect(parse("yse")).toBeNull();
    expect(parse("")).toBeNull();
  });

  /**
   * The same normalizer one column over. `parseDiveSiteLandmarks` does not drop
   * a landmark whose `kind` is not a kind — it reads it as a plain point of
   * interest and bounds the note — which is the right answer and the one the
   * first draft of this parser did not give: it took any object with two
   * strings, so the column stored a `kind` the type says cannot exist and a
   * note with no length at all. Its docblock names "what the CSV import still
   * accepts" as the caller it was written for.
   */
  it("normalizes a landmark the field guide's own parser would not take as written", () => {
    const row = prepareDiveSiteImport(
      buildCsv(
        [...DIVE_SITE_IMPORT_COLUMNS],
        [
          DIVE_SITE_IMPORT_COLUMNS.map((column) =>
            column === "name"
              ? "Bad Landmark"
              : column === "landmarks"
                ? JSON.stringify([
                    { name: "The Arch", kind: "not-a-kind", note: "x".repeat(1_000) },
                  ])
                : null,
          ),
        ],
      ),
    ).rows[0];
    const [landmark] = shapedLandmarks(row);
    expect(row?.issues).toEqual([]);
    expect(DIVE_SITE_LANDMARK_KINDS).toContain(landmark?.kind);
    expect(landmark?.note.length).toBeLessThan(1_000);
  });

  it("reads a bare name in a landmark cell as a landmark with nothing said about it", () => {
    const cells = DIVE_SITE_IMPORT_COLUMNS.map((column) =>
      column === "name" ? "Bare" : column === "landmarks" ? '["Cleaning station"]' : null,
    );
    const row = prepareDiveSiteImport(buildCsv([...DIVE_SITE_IMPORT_COLUMNS], [cells])).rows[0];
    expect(row?.issues).toEqual([]);
    expect(row?.landmarks).toEqual([
      { name: "Cleaning station", kind: "pointOfInterest", note: "" },
    ]);
  });

  /**
   * **A landmark photo from a file never names one of our stored objects.**
   * Storage URLs are public and carry no shop, so a CSV could name another
   * shop's photo; the editor's next save that took it off would queue that
   * object for deletion. A bundled root-relative photo is harmless and kept.
   */
  it("drops a stored landmark photo from a file, and keeps a bundled one", () => {
    vi.stubEnv("MEDIA_PUBLIC_URL_BASE", "https://media.example.com");
    try {
      const row = prepareDiveSiteImport(
        buildCsv(
          [...DIVE_SITE_IMPORT_COLUMNS],
          [
            DIVE_SITE_IMPORT_COLUMNS.map((column) =>
              column === "name"
                ? "Someone Else's Reef"
                : column === "landmarks"
                  ? JSON.stringify([
                      { name: "Theirs", photoUrl: "https://media.example.com/shop-heroes/x.jpg" },
                      { name: "Bundled", photoUrl: "/dive-sites/brain-coral.jpg" },
                    ])
                  : null,
            ),
          ],
        ),
      ).rows[0];
      const landmarks = shapedLandmarks(row);
      expect(landmarks[0]).not.toHaveProperty("photoUrl");
      expect(landmarks[1]?.photoUrl).toBe("/dive-sites/brain-coral.jpg");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  /**
   * **A photo URL the app holds is first-party.** `StoredPhoto`'s docblock says
   * nothing else can be written, and ADR 20260724-dive-site-media-ingestion
   * deleted the paste-a-URL form so a public page would never fetch from a
   * staff-chosen host and let it watch every visitor. A CSV column is that form
   * with extra steps.
   */
  it("drops a photo URL that is not ours, and says the row lost one", () => {
    const row = prepareDiveSiteImport(
      buildCsv(
        [...DIVE_SITE_IMPORT_COLUMNS],
        [
          DIVE_SITE_IMPORT_COLUMNS.map((column) =>
            column === "name"
              ? "Borrowed Photos"
              : column === "satellite_image_url"
                ? "https://tracker.example.com/pixel.png"
                : column === "image_urls"
                  ? JSON.stringify(["//tracker.example.com/a.png", "/uploads/ours.png"])
                  : null,
          ),
        ],
      ),
    ).rows[0];
    expect(row?.satelliteImageUrl).toBeNull();
    expect(row?.issues).toContain("foreign_image_url");
    expect(row?.issues).toContain("invalid_image_urls");
    // Protocol-relative is not root-relative, and it is the shape this refuses.
    expect(row?.imageUrls).toEqual(["/uploads/ours.png"]);
  });

  /**
   * **Our media origin is not the same as this shop's photo**.
   * Storage URLs are public and their keys carry no shop, so a file could name
   * another shop's stored photo in any of the three image columns; the editor's
   * next save that took it off would delete that shop's object. A stored URL is
   * kept only when this shop already holds it, which is what its own bundle
   * carries; a bundled `/dive-sites/...` path is always kept.
   */
  it("drops a stored photo this shop does not hold from every image column", () => {
    vi.stubEnv("MEDIA_PUBLIC_URL_BASE", "https://media.example.com");
    try {
      const theirs = "https://media.example.com/dive-sites/theirs.jpg";
      const ours = "https://media.example.com/dive-sites/ours.jpg";
      const csv = buildCsv(
        [...DIVE_SITE_IMPORT_COLUMNS],
        [
          DIVE_SITE_IMPORT_COLUMNS.map((column) =>
            column === "name"
              ? "Someone Else's Photos"
              : column === "satellite_image_url" || column === "route_image_url"
                ? theirs
                : column === "image_urls"
                  ? JSON.stringify([theirs, ours, "/dive-sites/brain-coral.jpg"])
                  : column === "landmarks"
                    ? JSON.stringify([
                        { name: "Theirs", photoUrl: theirs },
                        { name: "Ours", photoUrl: ours },
                      ])
                    : null,
          ),
        ],
      );
      const row = prepareDiveSiteImport(csv, new Set([ours])).rows[0];
      expect(row?.satelliteImageUrl).toBeNull();
      expect(row?.routeImageUrl).toBeNull();
      expect(row?.issues).toContain("foreign_image_url");
      expect(row?.issues).toContain("invalid_image_urls");
      expect(row?.imageUrls).toEqual([ours, "/dive-sites/brain-coral.jpg"]);
      const landmarks = shapedLandmarks(row);
      expect(landmarks[0]).not.toHaveProperty("photoUrl");
      expect(landmarks[1]?.photoUrl).toBe(ours);

      // With nothing held, no stored URL survives at all.
      const bare = prepareDiveSiteImport(csv).rows[0];
      expect(bare?.imageUrls).toEqual(["/dive-sites/brain-coral.jpg"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  /**
   * The set the import action passes: every photo this shop's own sites hold,
   * deleted ones included (a restore brings those back too), and nothing
   * another shop holds.
   */
  it("reads every photo a shop's own sites hold, and none of another shop's", async () => {
    vi.stubEnv("MEDIA_PUBLIC_URL_BASE", "https://media.example.com");
    try {
      const { db, shop } = ctx;
      const other = await insertShop(db, {
        name: "Other Reef",
        slug: "other-reef-photos",
        timezone: "America/New_York",
      });
      const [site] = await db
        .select({ id: diveSites.id })
        .from(diveSites)
        .where(eq(diveSites.shopId, shop.id));
      if (!site) throw new Error("expected a seeded site");
      await db
        .update(diveSites)
        .set({
          satelliteImageUrl: "https://media.example.com/a.jpg",
          routeImageUrl: "https://media.example.com/b.jpg",
          imageUrls: ["https://media.example.com/c.jpg"],
          landmarks: [
            {
              name: "Arch",
              kind: "pointOfInterest",
              note: "",
              photoUrl: "https://media.example.com/d.jpg",
            },
          ],
          deletedAt: nowDate(),
        })
        .where(eq(diveSites.id, site.id));
      await insertDiveSite(db, {
        shopId: other.id,
        name: "Their Reef",
        slug: "their-reef",
        imageUrls: ["https://media.example.com/theirs.jpg"],
      });

      const held = await diveSitePhotoUrlsHeldByShop(db, shop.id);
      for (const url of ["a", "b", "c", "d"])
        expect(held.has(`https://media.example.com/${url}.jpg`)).toBe(true);
      expect(held.has("https://media.example.com/theirs.jpg")).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  /**
   * **The caps the contacts importer already enforces**, from the module this
   * one borrows `parseCsv` from. Without them a 16 MB file of bare names is
   * hundreds of thousands of `createDiveSite` calls, each of which reads every
   * live site in the shop — quadratic, in one server action, with no outer
   * transaction, against a database every other tenant shares.
   */
  it("refuses a file that is too large, too long, too wide, or carries a huge cell", () => {
    const header = "name\n";
    expect(prepareDiveSiteImport(`${header}${"a".repeat(MAX_IMPORT_BYTES)}`).fatal).toBe(
      "file_too_large",
    );
    expect(
      prepareDiveSiteImport(
        header + Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `s${i}`).join("\n"),
      ).fatal,
    ).toBe("too_many_rows");
    expect(
      prepareDiveSiteImport(`name,${"a".repeat(MAX_IMPORT_CELL_LENGTH + 1)}\nx,y\n`).fatal,
    ).toBe("cell_too_long");
  });

  /**
   * A row matching a **deleted** site by name matched nothing, because
   * `editDiveSite` carries `deleted_at is null` — and the importer counted it
   * as updated anyway, then counted it as deleted on top. "1 updated, 1
   * deleted" over a library that had not changed at all, on exactly the
   * scenario the name match exists for.
   */
  it("says nothing was written when the name it matched belongs to a deleted site", async () => {
    const { db, shop } = ctx;
    const [site] = await listDiveSites(db, shop.id);
    if (!site) throw new Error("expected a seeded dive site");
    await db.update(diveSites).set({ deletedAt: nowDate() }).where(eq(diveSites.id, site.id));

    const csv = buildCsv(
      [...DIVE_SITE_IMPORT_COLUMNS],
      [DIVE_SITE_IMPORT_COLUMNS.map((column) => (column === "name" ? site.name : null))],
    );
    const summary = await commitDiveSiteImport(
      db,
      shop.id,
      prepareDiveSiteImport(csv),
      await anyStaffPersonId(db, shop.id),
    );
    expect(summary.updated).toBe(0);
    expect(summary.deleted).toBe(0);
    expect(summary.skipped).toEqual([{ rowNumber: 2, issues: ["not_written"] }]);
  });

  it("refuses a file with no name column, and an empty one", () => {
    expect(prepareDiveSiteImport("description,depth_range\na,b\n").fatal).toBe("no_name_column");
    expect(prepareDiveSiteImport("").fatal).toBe("file_empty");
  });

  /**
   * **The name is the key once the id is gone**, which is what makes a bundle
   * restore into a library whose ids have moved on — a shop that lost its
   * database and rebuilt it, or one that restored an older bundle over a newer
   * library. The row updates the site it names rather than creating a second
   * one: `(shop_id, name)` is unique, so a second one is not a thing that could
   * exist, and inventing "Molasses Reef 2" would have changed the library it
   * was asked to put back.
   */
  it("matches on the name when the id belongs to nobody here", async () => {
    const { db, shop } = ctx;
    const [existing] = await listDiveSites(db, shop.id);
    if (!existing) throw new Error("expected a seeded dive site");
    const csv = buildCsv(
      [...DIVE_SITE_IMPORT_COLUMNS],
      [
        DIVE_SITE_IMPORT_COLUMNS.map((column) =>
          column === "name"
            ? existing.name
            : column === "id"
              ? "11111111-2222-4333-8444-555555555555"
              : column === "description"
                ? "Restored from a bundle whose ids are gone"
                : null,
        ),
      ],
    );
    const summary = await commitDiveSiteImport(
      db,
      shop.id,
      prepareDiveSiteImport(csv),
      await anyStaffPersonId(db, shop.id),
    );
    expect(summary.created).toBe(0);
    expect(summary.updated).toBe(1);
    expect(summary.skipped).toEqual([]);

    const [restored] = await db
      .select()
      .from(diveSites)
      .where(and(eq(diveSites.shopId, shop.id), eq(diveSites.name, existing.name)));
    // The row it already had, rewritten — not a new one wearing the same name.
    expect(restored?.id).toBe(existing.id);
    expect(restored?.description).toBe("Restored from a bundle whose ids are gone");
  });

  /**
   * A deleted site comes back deleted. Putting the whole library back live
   * would republish briefings the shop retired, on public pages, without
   * anybody asking.
   */
  it("restores a deleted site still deleted", async () => {
    const { db, shop } = ctx;
    const [site] = await listDiveSites(db, shop.id);
    if (!site) throw new Error("expected a seeded dive site");
    const deletedAt = new Date("2026-08-01T12:00:00.000Z");
    await db.update(diveSites).set({ deletedAt }).where(eq(diveSites.id, site.id));

    // Exported while deleted — the bundle carries every site, deleted ones
    // included — then put back live, so the import has something to delete again.
    const csv = await exportedDiveSitesCsv(db, shop.id);
    await db.update(diveSites).set({ deletedAt: null }).where(eq(diveSites.id, site.id));
    expect((await listDiveSites(db, shop.id)).map((row) => row.name)).toContain(site.name);

    const summary = await commitDiveSiteImport(
      db,
      shop.id,
      prepareDiveSiteImport(csv),
      await anyStaffPersonId(db, shop.id),
    );
    expect(summary.deleted).toBe(1);

    const [restored] = await db
      .select()
      .from(diveSites)
      .where(and(eq(diveSites.shopId, shop.id), eq(diveSites.name, site.name)));
    expect(restored?.deletedAt?.toISOString()).toBe(deletedAt.toISOString());
    // And it is not on the library page, which is what deleted means.
    expect((await listDiveSites(db, shop.id)).map((row) => row.name)).not.toContain(site.name);
  });

  /** Two rows naming one site would otherwise report as two sites. */
  it("refuses the second of two rows naming the same site", async () => {
    const { db, shop, staffId } = await bareShopContext("import-duplicates");
    const row = (name: string) =>
      DIVE_SITE_IMPORT_COLUMNS.map((column) => (column === "name" ? name : null));
    const csv = buildCsv([...DIVE_SITE_IMPORT_COLUMNS], [row("Twin Caves"), row("Twin Caves")]);
    const summary = await commitDiveSiteImport(db, shop.id, prepareDiveSiteImport(csv), staffId);
    expect(summary.created).toBe(1);
    expect(summary.skipped).toEqual([{ rowNumber: 3, issues: ["duplicate_in_file"] }]);
  });
});

/**
 * A shop with no library at all.
 *
 * `seededShopContext` always seeds dive sites, and they cannot simply be
 * deleted: five tables carry a `dive_site_id` foreign key, so a `delete` is a
 * cascade this file has no business writing. An empty shop is the honest
 * fixture for "restore into somewhere the bundle did not come from", and it is
 * also the shape a shop leaving another system arrives in.
 */
async function bareShopContext(slug: string) {
  const db = await unseededTestDb();
  const shop = await insertShop(db, {
    name: "Bare Reef Divers",
    slug,
    timezone: "America/New_York",
  });
  const staff = await insertPerson(db, shop.id, {
    fullName: "Importer",
    email: `${slug}@example.com`,
  });
  return { db, shop, staffId: staff.id };
}

async function anyStaffPersonId(db: AppDb, shopId: string): Promise<string> {
  const [staff] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.shopId, shopId));
  if (!staff) throw new Error("expected a seeded person");
  return staff.id;
}
