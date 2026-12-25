import { expect, it } from "vitest";
import { importGlobalDiveSiteTemplate } from "@/db/sites/dive-site-template-updates";
import {
  countGlobalDiveSiteTemplates,
  listGlobalDiveSiteTemplates,
} from "@/db/sites/dive-site-templates";
import { countDiveSites } from "@/db/sites/dive-sites";
import { mustExist } from "@/lib/platform/must-exist";
import { fileScopedShopContext } from "@/test/db";
import { loadDiveSiteLibrary } from "./dive-site-library";

const ctx = fileScopedShopContext();

it("counts the whole library while the page and the pins answer the search", async () => {
  const { db, shop } = ctx;
  const library = await loadDiveSiteLibrary(db, shop.id, {
    filter: { query: "no site is called this" },
    page: 1,
    withCatalog: true,
  });
  expect(library.sitePage.rows).toEqual([]);
  expect(library.groups).toEqual([]);
  expect(library.mapRows).toEqual([]);
  expect(library.librarySize).toBe(await countDiveSites(db, shop.id));
  expect(library.catalogSize).toBe(await countGlobalDiveSiteTemplates(db));
});

it("leaves the pins alone when the map's own area narrows the list", async () => {
  const { db, shop } = ctx;
  const elsewhere = { south: -80, west: 100, north: -79, east: 101 };
  const narrowed = await loadDiveSiteLibrary(db, shop.id, {
    filter: { area: elsewhere },
    page: 1,
    withCatalog: false,
  });
  expect(narrowed.sitePage.rows).toEqual([]);
  expect(narrowed.mapRows.length).toBeGreaterThan(0);
  expect(narrowed.catalogSize).toBe(0);
});

it("names the published version behind an imported site on the page", async () => {
  const { db, shop } = ctx;
  const { templates } = await listGlobalDiveSiteTemplates(db, { limit: 1 });
  const { template } = mustExist(templates[0], "a published template");
  const site = mustExist(
    await importGlobalDiveSiteTemplate(db, shop.id, template.id),
    "the imported site",
  );
  const library = await loadDiveSiteLibrary(db, shop.id, {
    filter: { query: site.name },
    page: 1,
    withCatalog: false,
  });
  expect(library.sitePage.rows.map((row) => row.id)).toContain(site.id);
  expect(library.currentTemplateVersion.get(template.id)).toBe(template.currentVersion);
});
