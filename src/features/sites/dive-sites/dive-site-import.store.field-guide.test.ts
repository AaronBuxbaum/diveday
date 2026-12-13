import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { loadShopExportBundleInput } from "@/db/export";
import { peopleWithRemoved, shops } from "@/db/schema/index";
import {
  listDiveSiteCreatures,
  listDiveSites,
  replaceDiveSiteCreatures,
} from "@/db/sites/dive-sites";
import { buildCsv } from "@/lib/records/export";
import { MAX_IMPORT_BYTES, MAX_IMPORT_CELL_LENGTH, MAX_IMPORT_ROWS } from "@/lib/records/import";
import { MAX_SITE_CREATURES } from "@/lib/sites/dive-site-field-guide";
import { fileScopedShopContext, unseededTestDb } from "@/test/db";
import {
  DIVE_SITE_CREATURE_IMPORT_COLUMNS,
  DIVE_SITE_IMPORT_COLUMNS,
  isDiveSiteCreaturesCsv,
  prepareDiveSiteCreaturesImport,
  prepareDiveSiteImport,
} from "./dive-site-import.rules";
import { commitDiveSiteImport } from "./dive-site-import.store";
import { exportedCsv, exportedDiveSitesCsv } from "./dive-site-import.store.test-support";

const ctx = fileScopedShopContext();

/** Each site's guide, keyed by site name so two libraries can be compared. */
async function guidesByName(db: AppDb, shopId: string) {
  const guides = new Map<string, (string | null)[]>();
  for (const site of await listDiveSites(db, shopId)) {
    const rows = await listDiveSiteCreatures(db, shopId, site.id);
    guides.set(
      site.name,
      rows.map((row) => row.catalogSlug),
    );
  }
  return guides;
}

/**
 * **The field guide comes back with its sites**: the second
 * file of the same bundle, read in the same upload and joined on the ids the
 * sites pass just placed — never on the database.
 */
describe("restoring the field guide from dive_site_creatures.csv", () => {
  const creatureCsv = (rows: (string | number | null)[][]) =>
    buildCsv([...DIVE_SITE_CREATURE_IMPORT_COLUMNS], rows);
  const creatureRow = (siteId: string, slug: string, position: number) =>
    DIVE_SITE_CREATURE_IMPORT_COLUMNS.map((column) =>
      column === "dive_site_id"
        ? siteId
        : column === "catalog_slug"
          ? slug
          : column === "position"
            ? position
            : null,
    );
  const siteCsv = (rows: { id: string; name: string }[]) =>
    buildCsv(
      [...DIVE_SITE_IMPORT_COLUMNS],
      rows.map((site) =>
        DIVE_SITE_IMPORT_COLUMNS.map((column) =>
          column === "id" ? site.id : column === "name" ? site.name : null,
        ),
      ),
    );
  const SOURCE_ID = "11111111-1111-4111-8111-111111111111";

  it("knows every column the export writes, in the order it writes them", async () => {
    const { db, shop } = ctx;
    const bundle = await loadShopExportBundleInput(db, shop.id);
    const table = bundle?.tables.find((candidate) => candidate.file === "dive_site_creatures.csv");
    expect(table?.header).toEqual([...DIVE_SITE_CREATURE_IMPORT_COLUMNS]);
  });

  it("restores every site's species, in order, into a shop the bundle did not come from", async () => {
    const source = ctx;
    const expected = await guidesByName(source.db, source.shop.id);
    expect([...expected.values()].some((slugs) => slugs.length > 0)).toBe(true);
    const sitesFile = await exportedDiveSitesCsv(source.db, source.shop.id);
    const creaturesFile = await exportedCsv(source.db, source.shop.id, "dive_site_creatures.csv");
    expect(isDiveSiteCreaturesCsv(creaturesFile)).toBe(true);
    expect(isDiveSiteCreaturesCsv(sitesFile)).toBe(false);

    const target = await bareShopContext("import-guides");
    const creatures = prepareDiveSiteCreaturesImport(creaturesFile);
    expect(creatures.fatal).toBeNull();
    const summary = await commitDiveSiteImport(
      target.db,
      target.shop.id,
      prepareDiveSiteImport(sitesFile),
      target.staffId,
      creatures,
    );
    expect(summary.creaturesSkipped).toEqual([]);
    expect(summary.guides).toBe(expected.size);
    expect(await guidesByName(target.db, target.shop.id)).toEqual(expected);
  });

  it("leaves a site's guide alone when the upload carries no creatures file", async () => {
    const { db, shop } = ctx;
    const before = await guidesByName(db, shop.id);
    const summary = await commitDiveSiteImport(
      db,
      shop.id,
      prepareDiveSiteImport(await exportedDiveSitesCsv(db, shop.id)),
      await anyStaffPersonId(db, shop.id),
    );
    expect(summary.guides).toBe(0);
    expect(await guidesByName(db, shop.id)).toEqual(before);
  });

  it("skips a row naming a site the file did not place, even one this shop holds", async () => {
    const { db, shop } = ctx;
    const [held] = await listDiveSites(db, shop.id);
    if (!held) throw new Error("expected a seeded dive site");
    await replaceDiveSiteCreatures(db, shop.id, held.id, ["green-sea-turtle"]);
    const summary = await commitDiveSiteImport(
      db,
      shop.id,
      prepareDiveSiteImport(siteCsv([{ id: SOURCE_ID, name: "Brand New Ledge" }])),
      await anyStaffPersonId(db, shop.id),
      prepareDiveSiteCreaturesImport(
        creatureCsv([
          creatureRow(SOURCE_ID, "green-moray", 0),
          // The held site's real id, but not in this file's sites: never reached.
          creatureRow(held.id, "nurse-shark", 0),
          creatureRow("22222222-2222-4222-8222-222222222222", "nurse-shark", 0),
        ]),
      ),
    );
    expect(summary.creaturesSkipped).toEqual([
      { rowNumber: 3, issues: ["site_not_restored"] },
      { rowNumber: 4, issues: ["site_not_restored"] },
    ]);
    const guides = await guidesByName(db, shop.id);
    expect(guides.get("Brand New Ledge")).toEqual(["green-moray"]);
    expect(guides.get(held.name)).toEqual(["green-sea-turtle"]);
  });

  it("never writes onto another shop's site, whatever id the file names", async () => {
    const victim = ctx;
    const [theirs] = await listDiveSites(victim.db, victim.shop.id);
    if (!theirs) throw new Error("expected a seeded dive site");
    const before = await listDiveSiteCreatures(victim.db, victim.shop.id, theirs.id);
    const [attacker] = await victim.db
      .insert(shops)
      .values({ name: "Other Reef", slug: "import-guides-attacker", timezone: "UTC" })
      .returning();
    if (!attacker) throw new Error("shop insert failed");
    const [staff] = await victim.db
      .insert(peopleWithRemoved)
      .values({ shopId: attacker.id, fullName: "Attacker", email: "attacker@example.com" })
      .returning();
    if (!staff) throw new Error("person insert failed");

    // The file claims the victim's site id for its own row, then names it again.
    const summary = await commitDiveSiteImport(
      victim.db,
      attacker.id,
      prepareDiveSiteImport(siteCsv([{ id: theirs.id, name: "Borrowed Name" }])),
      staff.id,
      prepareDiveSiteCreaturesImport(creatureCsv([creatureRow(theirs.id, "nurse-shark", 0)])),
    );
    expect(summary.created).toBe(1);
    expect(await listDiveSiteCreatures(victim.db, victim.shop.id, theirs.id)).toEqual(before);
    const [mine] = await listDiveSites(victim.db, attacker.id);
    expect(mine?.id).not.toBe(theirs.id);
    expect(
      (await listDiveSiteCreatures(victim.db, attacker.id, mine?.id ?? "")).map(
        (row) => row.catalogSlug,
      ),
    ).toEqual(["nurse-shark"]);
  });

  it("drops a species DiveDay no longer carries, counts it, and keeps the rest of the guide", async () => {
    const { db, shop, staffId } = await bareShopContext("import-guides-unknown");
    const summary = await commitDiveSiteImport(
      db,
      shop.id,
      prepareDiveSiteImport(siteCsv([{ id: SOURCE_ID, name: "Kelp Wall" }])),
      staffId,
      prepareDiveSiteCreaturesImport(
        creatureCsv([
          creatureRow(SOURCE_ID, "nurse-shark", 2),
          creatureRow(SOURCE_ID, "kraken", 1),
          creatureRow(SOURCE_ID, "green-moray", 0),
        ]),
      ),
    );
    expect(summary.creaturesSkipped).toEqual([{ rowNumber: 3, issues: ["unknown_species"] }]);
    expect((await guidesByName(db, shop.id)).get("Kelp Wall")).toEqual([
      "green-moray",
      "nurse-shark",
    ]);
  });

  it("stores no repeat and nothing past the guide's limit", async () => {
    const { db, shop, staffId } = await bareShopContext("import-guides-limit");
    const slugs = [
      "green-moray",
      "nurse-shark",
      "green-sea-turtle",
      "hawksbill-turtle",
      "spotted-eagle-ray",
      "french-angelfish",
      "queen-angelfish",
      "great-barracuda",
      "stoplight-parrotfish",
    ];
    const summary = await commitDiveSiteImport(
      db,
      shop.id,
      prepareDiveSiteImport(siteCsv([{ id: SOURCE_ID, name: "Long Reef" }])),
      staffId,
      prepareDiveSiteCreaturesImport(
        creatureCsv([
          ...slugs.map((slug, index) => creatureRow(SOURCE_ID, slug, index)),
          creatureRow(SOURCE_ID, "green-moray", 99),
        ]),
      ),
    );
    const guide = (await guidesByName(db, shop.id)).get("Long Reef") ?? [];
    expect(guide).toHaveLength(MAX_SITE_CREATURES);
    expect(summary.creaturesSkipped.map((row) => row.issues[0]).sort()).toEqual([
      "duplicate_species",
      "too_many_species",
    ]);
  });

  it("refuses a creatures file it cannot read whole, and then writes no site either", async () => {
    const { db, shop, staffId } = await bareShopContext("import-guides-refused");
    const creatures = prepareDiveSiteCreaturesImport(
      `${DIVE_SITE_CREATURE_IMPORT_COLUMNS.join(",")},secret_column\n`,
    );
    expect(creatures.fatal).toBe("unknown_columns");
    const summary = await commitDiveSiteImport(
      db,
      shop.id,
      prepareDiveSiteImport(siteCsv([{ id: SOURCE_ID, name: "Untouched" }])),
      staffId,
      creatures,
    );
    expect(summary.created).toBe(0);
    expect(await listDiveSites(db, shop.id)).toEqual([]);
    expect(prepareDiveSiteCreaturesImport("position,name\n1,x\n").fatal).toBe("no_slug_column");
  });

  it("is bounded like the sites file", () => {
    const header = `${DIVE_SITE_CREATURE_IMPORT_COLUMNS.join(",")}\n`;
    expect(prepareDiveSiteCreaturesImport(`${header}${"a".repeat(MAX_IMPORT_BYTES)}`).fatal).toBe(
      "file_too_large",
    );
    expect(
      prepareDiveSiteCreaturesImport(
        header + Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `r${i}`).join("\n"),
      ).fatal,
    ).toBe("too_many_rows");
    expect(
      prepareDiveSiteCreaturesImport(
        `dive_site_id,catalog_slug\nx,${"a".repeat(MAX_IMPORT_CELL_LENGTH + 1)}\n`,
      ).fatal,
    ).toBe("cell_too_long");
  });
});

async function bareShopContext(slug: string) {
  const db = await unseededTestDb();
  const [shop] = await db
    .insert(shops)
    .values({ name: "Bare Reef Divers", slug, timezone: "America/New_York" })
    .returning();
  if (!shop) throw new Error("shop insert failed");
  const [staff] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Importer", email: `${slug}@example.com` })
    .returning();
  if (!staff) throw new Error("person insert failed");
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
