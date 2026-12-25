import { and, eq, isNull, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { diveSites, globalDiveSites, globalDiveSiteVersions, shops } from "@/db/schema";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { parseDiveSiteLandmarks } from "@/lib/sites/dive-site-landmarks";
import {
  type DiveSiteTemplateUndo,
  type DiveSiteTemplateUpdateMode,
  diveSiteTemplateDiff,
  diveSiteTemplateSnapshot,
  diveSiteTemplateSnapshotFromSite,
  mergedDiveSiteTemplateSnapshot,
} from "@/lib/sites/dive-site-template-sync";
import { isMarineLifeSlug } from "@/lib/sites/marine-life-catalog";
import { briefingInUnit, SITE_PROSE_FIELDS, siteProseInUnit } from "@/lib/sites/site-prose-units";
import {
  availableSiteSlug,
  fieldGuideOn,
  getDiveSite,
  listDiveSiteCreatures,
  replaceDiveSiteCreatures,
} from "./dive-sites";

export type DiveSiteTemplateUpdate = {
  templateName: string;
  currentVersion: number;
  latestVersion: number;
  diff: ReturnType<typeof diveSiteTemplateDiff>;
};

/**
 * The current revision for one shop site, diffed against its starting version. A missing baseline refuses the
 * preview: every writer of `sourceTemplateVersion` reads an existing version row, and none is deleted.
 */
export async function getDiveSiteTemplateUpdate(
  db: AppDb,
  shopId: string,
  siteId: string,
): Promise<DiveSiteTemplateUpdate | null> {
  const site = await getDiveSite(db, shopId, siteId);
  if (!site?.sourceTemplateId || site.sourceTemplateVersion == null) return null;

  const [template] = await db
    .select()
    .from(globalDiveSites)
    .where(eq(globalDiveSites.id, site.sourceTemplateId))
    .limit(1);
  if (!template || template.currentVersion <= site.sourceTemplateVersion) return null;

  const [latestVersion, baselineVersion] = await Promise.all([
    db
      .select()
      .from(globalDiveSiteVersions)
      .where(
        and(
          eq(globalDiveSiteVersions.globalDiveSiteId, template.id),
          eq(globalDiveSiteVersions.version, template.currentVersion),
        ),
      )
      .limit(1),
    db
      .select()
      .from(globalDiveSiteVersions)
      .where(
        and(
          eq(globalDiveSiteVersions.globalDiveSiteId, template.id),
          eq(globalDiveSiteVersions.version, site.sourceTemplateVersion),
        ),
      )
      .limit(1),
  ]);
  const latest = latestVersion[0];
  const baselineRow = baselineVersion[0];
  if (!latest || !baselineRow) return null;
  const creatures = await listDiveSiteCreatures(db, shopId, siteId);
  const currentSnapshot = diveSiteTemplateSnapshotFromSite({
    ...site,
    creatures: creatures.map((creature) => creature.catalogSlug ?? "").filter(isMarineLifeSlug),
  });
  // In the shop's unit, as its row was imported.
  const unit = await shopDepthUnit(db, shopId);
  const baseline = diveSiteTemplateSnapshot(briefingInUnit(baselineRow.briefing, unit));
  const latestSnapshot = diveSiteTemplateSnapshot(briefingInUnit(latest.briefing, unit));
  return {
    templateName: latest.briefing.name,
    currentVersion: site.sourceTemplateVersion,
    latestVersion: latest.version,
    diff: diveSiteTemplateDiff(currentSnapshot, baseline, latestSnapshot),
  };
}

/** Apply a reviewed catalog revision without replacing local media or route work. */
export async function pullDiveSiteTemplateUpdates(
  db: AppDb,
  shopId: string,
  siteId: string,
  mode: DiveSiteTemplateUpdateMode,
) {
  return db.transaction(async (tx) => {
    const [site] = await tx
      .select()
      .from(diveSites)
      .where(
        and(eq(diveSites.id, siteId), eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)),
      )
      .for("update");
    if (!site?.sourceTemplateId || site.sourceTemplateVersion == null) {
      return { status: "unavailable" as const };
    }

    const [template] = await tx
      .select()
      .from(globalDiveSites)
      .where(eq(globalDiveSites.id, site.sourceTemplateId))
      .limit(1);
    if (!template || template.currentVersion <= site.sourceTemplateVersion) {
      return { status: "unavailable" as const };
    }
    const latestVersion = await tx
      .select()
      .from(globalDiveSiteVersions)
      .where(
        and(
          eq(globalDiveSiteVersions.globalDiveSiteId, template.id),
          eq(globalDiveSiteVersions.version, template.currentVersion),
        ),
      )
      .limit(1);
    const baselineVersion = await tx
      .select()
      .from(globalDiveSiteVersions)
      .where(
        and(
          eq(globalDiveSiteVersions.globalDiveSiteId, template.id),
          eq(globalDiveSiteVersions.version, site.sourceTemplateVersion),
        ),
      )
      .limit(1);
    const latest = latestVersion[0];
    const baselineRow = baselineVersion[0];
    if (!latest || !baselineRow) return { status: "unavailable" as const };

    const creatures = await listDiveSiteCreatures(tx, shopId, siteId);
    const currentSnapshot = diveSiteTemplateSnapshotFromSite({
      ...site,
      creatures: creatures.map((creature) => creature.catalogSlug ?? "").filter(isMarineLifeSlug),
    });
    const unit = await shopDepthUnit(tx, shopId);
    const baseline = diveSiteTemplateSnapshot(briefingInUnit(baselineRow.briefing, unit));
    const latestSnapshot = diveSiteTemplateSnapshot(briefingInUnit(latest.briefing, unit));
    const diff = diveSiteTemplateDiff(currentSnapshot, baseline, latestSnapshot);
    // With the field guide off, a pull writes neither species nor tips heading.
    const guideOn = await fieldGuideOn(tx, shopId);
    const pulled = mergedDiveSiteTemplateSnapshot(currentSnapshot, baseline, latestSnapshot, mode);
    const merged = guideOn
      ? pulled
      : {
          ...pulled,
          creatures: currentSnapshot.creatures,
          fieldGuideTipsHeading: currentSnapshot.fieldGuideTipsHeading,
        };
    const [updated] = await tx
      .update(diveSites)
      .set({
        // Bumps the edit generation, as every writer of this prose must.
        rowVersion: sql`${diveSites.rowVersion} + 1`,
        description: merged.description,
        locationName: merged.locationName,
        forecastLatitude: merged.forecastLatitude,
        forecastLongitude: merged.forecastLongitude,
        marineLife: merged.marineLife,
        marineLifeDescription: merged.marineLifeDescription,
        difficultyLevel: merged.difficultyLevel,
        snorkelSuitable: merged.snorkelSuitable,
        depthMinMeters: merged.depthMinMeters,
        maxDepthMeters: merged.maxDepthMeters,
        expectedBottomTimeMinutes: merged.expectedBottomTimeMinutes,
        currentNote: merged.currentNote,
        divePlan: merged.divePlan,
        fitTone: merged.fitTone,
        fitNote: merged.fitNote,
        fieldGuideTipsHeading: merged.fieldGuideTipsHeading,
        landmarks: merged.landmarks,
        minimumCertificationLevel: merged.minimumCertificationLevel,
        requiredSpecialties: merged.requiredSpecialties,
        requiresNitrox: merged.requiresNitrox,
        sourceTemplateVersion: latest.version,
        templateUpdateUndo: {
          sourceTemplateVersion: site.sourceTemplateVersion,
          snapshot: currentSnapshot,
        } satisfies DiveSiteTemplateUndo,
      })
      .where(and(eq(diveSites.id, siteId), eq(diveSites.shopId, shopId)))
      .returning();
    if (!updated) return { status: "unavailable" as const };
    if (guideOn) await replaceDiveSiteCreatures(tx, shopId, siteId, merged.creatures);
    return { status: "updated" as const, mode, diff, site: updated };
  });
}

/** Restore the managed fields from the last template pull, once. */
export async function undoDiveSiteTemplateUpdate(db: AppDb, shopId: string, siteId: string) {
  return db.transaction(async (tx) => {
    const [site] = await tx
      .select()
      .from(diveSites)
      .where(
        and(eq(diveSites.id, siteId), eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)),
      )
      .for("update");
    const undo = site?.templateUpdateUndo;
    if (!site || !undo) return { status: "unavailable" as const };
    // As the pull: with the field guide off, the undo leaves its fields alone.
    const guideOn = await fieldGuideOn(tx, shopId);

    const [restored] = await tx
      .update(diveSites)
      .set({
        // Bumps the edit generation, as every writer of this prose must.
        rowVersion: sql`${diveSites.rowVersion} + 1`,
        description: undo.snapshot.description,
        locationName: undo.snapshot.locationName,
        forecastLatitude: undo.snapshot.forecastLatitude,
        forecastLongitude: undo.snapshot.forecastLongitude,
        marineLife: undo.snapshot.marineLife,
        marineLifeDescription: undo.snapshot.marineLifeDescription,
        difficultyLevel: undo.snapshot.difficultyLevel,
        snorkelSuitable: undo.snapshot.snorkelSuitable,
        depthMinMeters: undo.snapshot.depthMinMeters ?? null,
        maxDepthMeters: undo.snapshot.maxDepthMeters,
        expectedBottomTimeMinutes: undo.snapshot.expectedBottomTimeMinutes,
        currentNote: undo.snapshot.currentNote,
        divePlan: undo.snapshot.divePlan,
        fitTone: undo.snapshot.fitTone,
        fitNote: undo.snapshot.fitNote,
        fieldGuideTipsHeading: guideOn
          ? undo.snapshot.fieldGuideTipsHeading
          : site.fieldGuideTipsHeading,
        landmarks: undo.snapshot.landmarks,
        minimumCertificationLevel: undo.snapshot.minimumCertificationLevel,
        requiredSpecialties: undo.snapshot.requiredSpecialties,
        requiresNitrox: undo.snapshot.requiresNitrox,
        sourceTemplateVersion: undo.sourceTemplateVersion,
        templateUpdateUndo: null,
      })
      .where(and(eq(diveSites.id, siteId), eq(diveSites.shopId, shopId)))
      .returning();
    if (!restored) return { status: "unavailable" as const };
    if (guideOn) await replaceDiveSiteCreatures(tx, shopId, siteId, undo.snapshot.creatures);
    return { status: "undone" as const, site: restored };
  });
}

/** How this shop reads depth, for the catalog's measures (`briefingInUnit`). */
async function shopDepthUnit(db: DbExecutor, shopId: string): Promise<DepthUnit> {
  const [shop] = await db
    .select({ depthUnit: shops.depthUnit })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  return shop?.depthUnit ?? "meters";
}

/**
 * A depth-unit switch reconverts catalog prose: a site follows only when its prose still equals its source version
 * in the old unit. Edited or hand-written sites are left whole and named.
 */
export async function convertImportedSiteProseToUnit(
  db: DbExecutor,
  shopId: string,
  from: DepthUnit,
  to: DepthUnit,
): Promise<{ converted: number; leftAlone: number; leftAloneNames: string[] }> {
  if (from === to) return { converted: 0, leftAlone: 0, leftAloneNames: [] };
  // Inside the caller's transaction this nests as a savepoint.
  return db.transaction(async (tx) => {
    const sites = await tx
      .select({ site: diveSites, sourceBriefing: globalDiveSiteVersions.briefing })
      .from(diveSites)
      .leftJoin(
        globalDiveSiteVersions,
        and(
          eq(globalDiveSiteVersions.globalDiveSiteId, diveSites.sourceTemplateId),
          eq(globalDiveSiteVersions.version, diveSites.sourceTemplateVersion),
        ),
      )
      .where(and(eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)))
      .orderBy(diveSites.name)
      .for("update", { of: diveSites });
    let converted = 0;
    const leftAloneNames: string[] = [];
    // A site the conversion cannot vouch for (hand-written, or its source
    // version is gone) is left whole; it is named when it says a measure.
    const namesMeasure = (site: (typeof sites)[number]["site"]) =>
      [
        ...SITE_PROSE_FIELDS.map((field) => site[field]),
        ...parseDiveSiteLandmarks(site.landmarks).map((l) => l.note),
      ].some((text) => typeof text === "string" && siteProseInUnit(text, to) !== text);
    for (const { site, sourceBriefing } of sites) {
      if (!sourceBriefing) {
        if (namesMeasure(site)) leftAloneNames.push(site.name);
        continue;
      }
      const before = briefingInUnit(sourceBriefing, from);
      const after = briefingInUnit(sourceBriefing, to);
      const proseOf = (briefing: typeof before) => ({
        fields: SITE_PROSE_FIELDS.map((field) => briefing[field] ?? null),
        notes: (briefing.landmarks ?? []).map((landmark) => landmark.note),
      });
      const wanted = proseOf(before);
      const target = proseOf(after);
      // Nothing in this catalog entry names a measure: nothing to follow.
      if (JSON.stringify(wanted) === JSON.stringify(target)) continue;
      const landmarks = parseDiveSiteLandmarks(site.landmarks);
      const untouched =
        SITE_PROSE_FIELDS.every((field, index) => (site[field] ?? null) === wanted.fields[index]) &&
        JSON.stringify(landmarks.map((landmark) => landmark.note)) === JSON.stringify(wanted.notes);
      if (!untouched) {
        leftAloneNames.push(site.name);
        continue;
      }
      await tx
        .update(diveSites)
        .set({
          // Bumps the editor's generation like any other writer of this prose
          rowVersion: sql`${diveSites.rowVersion} + 1`,
          ...Object.fromEntries(SITE_PROSE_FIELDS.map((field) => [field, after[field] ?? null])),
          landmarks: landmarks.map((landmark, index) => ({
            ...landmark,
            note: target.notes[index] ?? landmark.note,
          })),
        })
        .where(and(eq(diveSites.id, site.id), eq(diveSites.shopId, shopId)));
      converted += 1;
    }
    return { converted, leftAlone: leftAloneNames.length, leftAloneNames };
  });
}

export async function importGlobalDiveSiteTemplate(
  db: AppDb,
  shopId: string,
  globalSiteId: string,
) {
  const [row] = await db
    .select({ template: globalDiveSites, version: globalDiveSiteVersions })
    .from(globalDiveSites)
    .innerJoin(
      globalDiveSiteVersions,
      and(
        eq(globalDiveSiteVersions.globalDiveSiteId, globalDiveSites.id),
        eq(globalDiveSiteVersions.version, globalDiveSites.currentVersion),
      ),
    )
    .where(eq(globalDiveSites.id, globalSiteId))
    .limit(1);
  if (!row) return null;
  // Every measure in the shop's own unit: the copy is
  // the shop's words from here on, and a feet shop's words say feet.
  const briefing = briefingInUnit(row.version.briefing, await shopDepthUnit(db, shopId));
  // `creatureSlugs` become the shop's own field-guide rows.
  const { creatureSlugs, difficultyLevel, ...columns } = briefing;
  // Slug minted from the deconflicted name, so "Molasses Reef 2" gets its own segment.
  const name = await availableSiteName(db, shopId, briefing.name);
  const [site] = await db
    .insert(diveSites)
    .values({
      shopId,
      ...columns,
      difficultyLevel,
      name,
      slug: await availableSiteSlug(db, shopId, name),
      sourceTemplateId: row.template.id,
      sourceTemplateVersion: row.version.version,
      imageUrls: briefing.imageUrls ?? [],
      landmarks: briefing.landmarks ?? [],
    })
    .returning();
  if (!site) return null;
  // A slug the catalog no longer carries is dropped, not imported blank.
  const creatures = (creatureSlugs ?? []).filter(isMarineLifeSlug);
  if (creatures.length > 0) await replaceDiveSiteCreatures(db, shopId, site.id, creatures);
  return site;
}

/**
 * `name`, or the first free `name 2`, `name 3`, … for this shop: an import cannot choose its own name, and
 * `dive_sites_shop_name_unique` includes archived sites.
 */
async function availableSiteName(db: AppDb, shopId: string, name: string): Promise<string> {
  const taken = new Set(
    (
      await db.select({ name: diveSites.name }).from(diveSites).where(eq(diveSites.shopId, shopId))
    ).map((row) => row.name),
  );
  let candidate = name;
  for (let suffix = 2; taken.has(candidate); suffix += 1) candidate = `${name} ${suffix}`;
  return candidate;
}
