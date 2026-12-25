import { eq, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { diveSites, globalDiveSites, globalDiveSiteVersions, shops } from "@/db/schema";
import { ownedDiveSitePhotos, planDiveSitePhotoRelease } from "@/db/sites/dive-site-photos";
import {
  convertImportedSiteProseToUnit,
  getDiveSiteTemplateUpdate,
  importGlobalDiveSiteTemplate,
} from "@/db/sites/dive-site-template-updates";
import {
  availableSiteSlug,
  countDiveSites,
  diveSiteLibrarySize,
  fieldGuideOn,
  getDiveSiteBySlug,
  listSiteBottomTimeOverrides,
  replaceDiveSiteCreatures,
  shopSearchAnchor,
} from "@/db/sites/dive-sites";
import { insertDiveSite } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, read, type Scene, scene } from "../scene";

const SLUG = "swept-wall";
const PHOTO = "https://media.example/swept-wall.jpg";

async function library(db: AppDb, a: ShopA) {
  const site = await insertDiveSite(db, {
    shopId: a.shopId,
    name: "AAA swept wall",
    slug: SLUG,
    description: "The wall drops to 60 ft.",
    imageUrls: [PHOTO],
    forecastLatitude: 7.34,
    forecastLongitude: 134.48,
    expectedBottomTimeMinutes: 47,
  });
  const [template] = await db
    .select({ id: globalDiveSites.id, version: globalDiveSites.currentVersion })
    .from(globalDiveSites)
    .orderBy(globalDiveSites.slug)
    .limit(1);
  if (!template) throw new Error("no global dive site template");
  const imported = await importGlobalDiveSiteTemplate(db, a.shopId, template.id);
  if (!imported) throw new Error("the template was not imported");
  await db.execute(sql`insert into ${globalDiveSiteVersions} (global_dive_site_id, version, briefing)
    select global_dive_site_id, version + 1, briefing || '{"description":"A newer briefing"}'::jsonb
    from ${globalDiveSiteVersions}
    where global_dive_site_id = ${template.id} and version = ${template.version}`);
  await db
    .update(globalDiveSites)
    .set({ currentVersion: template.version + 1 })
    .where(eq(globalDiveSites.id, template.id));
  await db.update(diveSites).set({ difficultyLevel: null }).where(eq(diveSites.id, imported.id));
  await replaceDiveSiteCreatures(db, a.shopId, site.id, ["arrow-blenny"]);
  return { siteId: site.id, importedId: imported.id, templateId: template.id };
}

export const SITES_SCENES: readonly Scene[] = [
  scene(
    async (db, a, b) => {
      await db.update(shops).set({ fieldGuideEnabled: true }).where(eq(shops.id, a.shopId));
      await db.update(shops).set({ fieldGuideEnabled: false }).where(eq(shops.id, b.shopId));
    },
    ({ shopId }) => [call(fieldGuideOn, shopId)],
  ),
  scene(library, ({ shopId }, held) => [
    call(availableSiteSlug, shopId, "Swept wall"),
    call(countDiveSites, shopId),
    call(diveSiteLibrarySize, shopId),
    call(shopSearchAnchor, shopId),
    call(listSiteBottomTimeOverrides, shopId),
    call(getDiveSiteBySlug, shopId, SLUG),
    call(getDiveSiteTemplateUpdate, shopId, held.importedId),
    call(importGlobalDiveSiteTemplate, shopId, held.templateId),
    call(convertImportedSiteProseToUnit, shopId, "feet", "meters"),
    call(replaceDiveSiteCreatures, shopId, held.siteId, []),
    read(ownedDiveSitePhotos, [shopId, [PHOTO]], (photos) => photos.urls),
    read(planDiveSitePhotoRelease, [shopId, held.siteId, [PHOTO]], (release) => release()),
  ]),
];
