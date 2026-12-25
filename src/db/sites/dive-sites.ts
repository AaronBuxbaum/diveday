import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import { violatesUniqueIndex } from "@/db/platform/query-helpers";
import { asText } from "@/db/platform/sql-values";
import {
  type DiveSiteFitTone,
  type DiveSpecialty,
  diveSiteCreatures,
  diveSites,
  shops,
} from "@/db/schema";
import { forgetTranslationsOf } from "@/db/shop-setup/shop-text-translations";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import { containsPattern } from "@/lib/platform/like-pattern";
import {
  type DiveSiteDifficulty,
  SITE_LIBRARY_GROUPS,
  type SiteLibraryGroupLabel,
} from "@/lib/sites/dive-site-difficulty";
import type { DiveSiteLandmark } from "@/lib/sites/dive-site-landmarks";
import { DEFAULT_ROUTE_ZOOM, type RoutePoint } from "@/lib/sites/dive-site-route";
import { diveSiteSlugFrom } from "@/lib/sites/dive-site-slug";
import type { MarineLifeSlug } from "@/lib/sites/marine-life-catalog";
import type { TidePreference } from "@/lib/sites/tides";
import { nowDate } from "@/lib/time/clock";
import { serviceWindowCoversInstant, serviceWindowFrom } from "@/lib/trips/service-window";

export type DiveSiteInput = {
  shopId: string;
  name: string;
  description?: string;
  locationName?: string;
  forecastLatitude?: number | null;
  forecastLongitude?: number | null;
  /** The NOAA station this site's tide is read against; null/undefined says nothing about the tide. */
  tideStationId?: string | null;
  /** Never written as given: `confirmedStationWrite` lands true only for the pairing the row already holds. */
  tideStationConfirmed?: boolean;
  /** When the site dives best; omitting it writes `"any"`, since every field given is overwritten. */
  tidePreference?: TidePreference;
  satelliteImageUrl?: string;
  routeImageUrl?: string;
  imageUrls?: string[];
  marineLife?: string;
  marineLifeDescription?: string;
  /** How demanding the site is, as a code (`src/lib/sites/dive-site-difficulty.ts`). */
  difficultyLevel?: DiveSiteDifficulty | null;
  /** Whether snorkelers get anything out of the site; null/undefined is "not said". */
  snorkelSuitable?: boolean | null;

  depthRange?: string;
  /** The shallow end in metres; needs `maxDepthMeters`, never above it (src/lib/sites/dive-site-depth.ts). */
  depthMinMeters?: number | null;
  /** Canonical metres, whatever unit the shop typed it in (src/lib/sites/depth-units.ts). */
  maxDepthMeters?: number | null;
  /** This site's own time in the water; null/undefined leaves the shop's figure standing. */
  expectedBottomTimeMinutes?: number | null;
  currentNote?: string;
  divePlan?: string;
  conservationNote?: string;
  /** Which fit reading the briefing shows; null/undefined derives it (src/lib/sites/diver-planning.ts). */
  fitTone?: DiveSiteFitTone | null;
  fitNote?: string;
  fieldGuideTipsHeading?: string;
  landmarks?: DiveSiteLandmark[];
  /** Replaced wholesale on every save; undefined leaves the existing guide alone. */
  creatures?: readonly MarineLifeSlug[];
  /** The site's inherent cert gate; composed into every trip that visits it. */
  minimumCertificationLevel?: CertificationLevel | null;
  requiredSpecialties?: DiveSpecialty[];
  requiresNitrox?: boolean;
  /** Waypoints the shop clicked onto the satellite frame (src/lib/sites/dive-site-route.ts). */
  routePoints?: RoutePoint[];
  routeLabel?: string;
  routeNote?: string;
  /** The zoom those waypoints were drawn at, and must be rendered at. */
  routeZoom?: number;
  /** The shop's note about running this site; undefined leaves the row alone. The stamp moves only when the words change. */
  planningNote?: { words: string; byPersonId: string };
};

export async function listDiveSites(db: AppDb, shopId: string) {
  return db
    .select()
    .from(diveSites)
    .where(and(eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)))
    .orderBy(asc(diveSites.name));
}

export async function countDiveSites(db: AppDb, shopId: string) {
  const [row] = await db
    .select({ total: count() })
    .from(diveSites)
    .where(and(eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)));
  return row?.total ?? 0;
}

/** Live site names for the manifest's executed-dive picker, without briefing payloads. */
export async function listDiveSiteNames(db: AppDb, shopId: string) {
  return db
    .select({ id: diveSites.id, name: diveSites.name })
    .from(diveSites)
    .where(and(eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)))
    .orderBy(asc(diveSites.name));
}

/** Sites that override `shops.bottom_time_minutes`, alphabetically; empty when none do. */
export async function listSiteBottomTimeOverrides(db: AppDb, shopId: string) {
  const rows = await db
    .select({
      id: diveSites.id,
      name: diveSites.name,
      minutes: diveSites.expectedBottomTimeMinutes,
    })
    .from(diveSites)
    .where(
      and(
        eq(diveSites.shopId, shopId),
        isNull(diveSites.deletedAt),
        isNotNull(diveSites.expectedBottomTimeMinutes),
      ),
    )
    .orderBy(asc(diveSites.name));
  return rows.flatMap((row) => (row.minutes == null ? [] : [{ ...row, minutes: row.minutes }]));
}

/** The shop's anchor for address-search bias: its first site by name with both coordinates, or null. */
export async function shopSearchAnchor(
  db: AppDb,
  shopId: string,
): Promise<{ longitude: number; latitude: number } | null> {
  const [site] = await db
    .select({ latitude: diveSites.forecastLatitude, longitude: diveSites.forecastLongitude })
    .from(diveSites)
    .where(
      and(
        eq(diveSites.shopId, shopId),
        isNull(diveSites.deletedAt),
        isNotNull(diveSites.forecastLatitude),
        isNotNull(diveSites.forecastLongitude),
      ),
    )
    .orderBy(asc(diveSites.name))
    .limit(1);
  if (site?.latitude == null || site?.longitude == null) return null;
  return { longitude: site.longitude, latitude: site.latitude };
}

/** Three rows of cards on the widest grid the library page uses. */
const DIVE_SITE_PAGE_SIZE = PAGE_SIZE.list;

export type DiveSiteListFilter = {
  /** Matched against the site name *and* its location — staff recall either. */
  query?: string;
  /** One difficulty level, or `unrated` for the sites nobody has rated. */
  difficulty?: "beginner" | "intermediate" | "advanced" | "unrated";
  /** Sites that ask for nitrox, or for one specialty card. */
  need?: "nitrox" | "deep" | "wreck" | "night" | "drysuit" | "cavern";
  /** Only sites whose map point sits inside this rectangle. */
  area?: { south: number; west: number; north: number; east: number };
};

/** The search and chip conditions, shared by list and map so the pins match the rows. */
function siteFilterConditions(filter: DiveSiteListFilter) {
  const like = filter.query?.trim() ? containsPattern(filter.query.trim()) : undefined;
  return [
    // A null `locationName` simply never matches — `ilike` on NULL is NULL,
    // which `or` treats as "not this branch" rather than excluding the row.
    like ? or(ilike(diveSites.name, like), ilike(diveSites.locationName, like)) : undefined,
    filter.difficulty === "unrated"
      ? isNull(diveSites.difficultyLevel)
      : filter.difficulty
        ? eq(diveSites.difficultyLevel, filter.difficulty)
        : undefined,
    filter.need === "nitrox"
      ? eq(diveSites.requiresNitrox, true)
      : filter.need
        ? sql`${diveSites.requiredSpecialties} @> ${JSON.stringify([filter.need])}::jsonb`
        : undefined,
    filter.area
      ? and(
          gte(diveSites.forecastLatitude, filter.area.south),
          lte(diveSites.forecastLatitude, filter.area.north),
          gte(diveSites.forecastLongitude, filter.area.west),
          lte(diveSites.forecastLongitude, filter.area.east),
        )
      : undefined,
  ];
}

/** One page of the library. The name search rides `dive_sites_name_trgm_idx`; location is a per-shop scan. */
export async function listDiveSitesPage(
  db: AppDb,
  shopId: string,
  filter: DiveSiteListFilter = {},
  page: { page?: number; pageSize?: number } = {},
) {
  const where = and(
    eq(diveSites.shopId, shopId),
    isNull(diveSites.deletedAt),
    ...siteFilterConditions(filter),
  );
  // Shared `offsetPage` lands a past-the-end page on the last one (ADR 20260803-one-pagination-model).
  return offsetPage({
    page: page.page,
    pageSize: page.pageSize ?? DIVE_SITE_PAGE_SIZE,
    countRows: async () => {
      const [counted] = await db.select({ total: count() }).from(diveSites).where(where);
      return counted?.total ?? 0;
    },
    fetchRows: async (offset, limit) =>
      db
        .select()
        .from(diveSites)
        .where(where)
        // Group-major then name, so a group never interleaves across pages (ADR 20260827-the-shops-shelves).
        // `difficulty_level` is an enum: it sorts by declaration order, NULL (unrated) last.
        // `dive_sites_shop_name_unique` makes name a total order; `id` is the tiebreak.
        .orderBy(asc(diveSites.difficultyLevel), asc(diveSites.name), asc(diveSites.id))
        .limit(limit)
        .offset(offset),
  });
}

/** Map records for every live site with coordinates: follows search and chips, not page or area; long copy is capped. */
export async function listDiveSiteMapRows(
  db: AppDb,
  shopId: string,
  filter: Omit<DiveSiteListFilter, "area"> = {},
) {
  return db
    .select({
      id: diveSites.id,
      name: diveSites.name,
      locationName: diveSites.locationName,
      latitude: diveSites.forecastLatitude,
      longitude: diveSites.forecastLongitude,
      description:
        sql`substring(coalesce(nullif(${diveSites.description}, ''), ${diveSites.currentNote}) from 1 for 360)`
          .mapWith(asText)
          .nullable(),
      difficultyLevel: diveSites.difficultyLevel,
      depthMinMeters: diveSites.depthMinMeters,
      maxDepthMeters: diveSites.maxDepthMeters,
      depthRange: diveSites.depthRange,
    })
    .from(diveSites)
    .where(
      and(
        eq(diveSites.shopId, shopId),
        isNull(diveSites.deletedAt),
        isNotNull(diveSites.forecastLatitude),
        isNotNull(diveSites.forecastLongitude),
        ...siteFilterConditions(filter),
      ),
    )
    .orderBy(asc(diveSites.name), asc(diveSites.id));
}

export type SiteLibraryGroup = {
  label: SiteLibraryGroupLabel;
  sites: (typeof diveSites.$inferSelect)[];
};

/**
 * One page grouped by difficulty (ADR 20260827-the-shops-shelves), never by `siteFit`, a tone read
 * from free text. Unrated last; empty groups never render.
 */
export function groupSiteLibrary(
  rows: readonly (typeof diveSites.$inferSelect)[],
): SiteLibraryGroup[] {
  const buckets = new Map<SiteLibraryGroupLabel, (typeof diveSites.$inferSelect)[]>();
  for (const row of rows) {
    const label: SiteLibraryGroupLabel = row.difficultyLevel ?? "unrated";
    const bucket = buckets.get(label);
    if (bucket) bucket.push(row);
    else buckets.set(label, [row]);
  }
  // Canonical order, so rows handed over in any order still come out easiest-first.
  return SITE_LIBRARY_GROUPS.flatMap((label) => {
    const sites = buckets.get(label);
    return sites && sites.length > 0 ? [{ label, sites }] : [];
  });
}

/** Sites over the whole library, not the page: a search that empties the table must not answer "nothing here". */
export async function diveSiteLibrarySize(db: AppDb, shopId: string) {
  const [row] = await db
    .select({ total: count() })
    .from(diveSites)
    .where(and(eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)));
  return row?.total ?? 0;
}

/** The site a public `/s/<shop>/sites/<segment>` URL names, scoped to the shop and live rows (N-48), or null. */
export async function getDiveSiteBySlug(db: AppDb, shopId: string, slug: string) {
  const [site] = await db
    .select()
    .from(diveSites)
    .where(and(eq(diveSites.slug, slug), eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)))
    .limit(1);
  return site ?? null;
}

export async function getDiveSite(db: AppDb, shopId: string, siteId: string) {
  const [site] = await db
    .select()
    .from(diveSites)
    .where(and(eq(diveSites.id, siteId), eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)))
    .limit(1);
  return site ?? null;
}

/** A code, never a sentence; the site forms word it. */
export const SITE_NAME_TAKEN = "name_taken";

/** A site write's outcome, or the one collision the database decides. */
export type DiveSiteWrite<T> = T | typeof SITE_NAME_TAKEN;

/**
 * Turns a `dive_sites_shop_name_unique` violation into an answer: a concurrent save can take the name between
 * read and write. Matched by index name, not SQLSTATE, since a 23505 from `dive_site_creatures` is a bug.
 * The index includes archived sites.
 */
// no-shop-ok: a lock or write wrapper that returns no row
export async function refusingNameClash<T>(
  db: DbExecutor,
  write: (db: DbExecutor) => Promise<T>,
): Promise<DiveSiteWrite<T>> {
  try {
    // Own savepoint, so a clash rolls back only this write; a bare 23505 would abort the caller's transaction.
    return await db.transaction((savepoint) => write(savepoint));
  } catch (error) {
    if (violatesUniqueIndex(error, "dive_sites_shop_name_unique")) return SITE_NAME_TAKEN;
    throw error;
  }
}

/** The site's public segment, unique among live sites; read-then-mint, since a clash needs two names folding to one slug. */
export async function availableSiteSlug(
  db: DbExecutor,
  shopId: string,
  name: string,
): Promise<string> {
  const rows = await db
    .select({ slug: diveSites.slug })
    .from(diveSites)
    .where(and(eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)));
  return diveSiteSlugFrom(
    name,
    rows.map((row) => row.slug),
  );
}

/** What `tide_station_confirmed` may become for this write's id (ADR 20260907-noaa-tide-predictions; `docs/engineering/code-notes/db-sites-dive-sites.md`). */
function confirmedStationWrite(input: DiveSiteInput) {
  const stationId = input.tideStationId || null;
  if (!stationId || !input.tideStationConfirmed) return false;
  return sql`${diveSites.tideStationId} = ${stationId}`;
}

export async function createDiveSite(db: DbExecutor, input: DiveSiteInput) {
  const [site] = await db
    .insert(diveSites)
    .values({
      ...input,
      slug: await availableSiteSlug(db, input.shopId, input.name),
      description: input.description || null,
      locationName: input.locationName || null,
      forecastLatitude: input.forecastLatitude ?? null,
      forecastLongitude: input.forecastLongitude ?? null,
      tideStationId: input.tideStationId || null,
      // Insert: pairing and answer land together; a tick with no station is dropped.
      tideStationConfirmed: Boolean((input.tideStationId || null) && input.tideStationConfirmed),
      tidePreference: input.tidePreference ?? "any",
      satelliteImageUrl: input.satelliteImageUrl || null,
      routeImageUrl: input.routeImageUrl || null,
      imageUrls: input.imageUrls ?? [],
      marineLife: input.marineLife || null,
      marineLifeDescription: input.marineLifeDescription || null,
      difficultyLevel: input.difficultyLevel ?? null,
      snorkelSuitable: input.snorkelSuitable ?? null,
      depthRange: input.depthRange || null,
      expectedBottomTimeMinutes: input.expectedBottomTimeMinutes ?? null,
      currentNote: input.currentNote || null,
      divePlan: input.divePlan || null,
      conservationNote: input.conservationNote || null,
      fitTone: input.fitTone ?? null,
      fitNote: input.fitNote || null,
      fieldGuideTipsHeading: input.fieldGuideTipsHeading || null,
      landmarks: input.landmarks ?? [],
      minimumCertificationLevel: input.minimumCertificationLevel ?? null,
      requiredSpecialties: input.requiredSpecialties ?? [],
      requiresNitrox: input.requiresNitrox ?? false,
      routePoints: input.routePoints ?? [],
      routeLabel: input.routeLabel || null,
      routeNote: input.routeNote || null,
      routeZoom: input.routeZoom ?? DEFAULT_ROUTE_ZOOM,
      // The input holds note and author as one object; the row has three columns.
      planningNote: input.planningNote?.words.trim() || null,
      planningNoteAt: input.planningNote?.words.trim() ? nowDate() : null,
      planningNoteByPersonId: input.planningNote?.words.trim()
        ? input.planningNote.byPersonId
        : null,
      templateUpdateUndo: null,
    })
    .returning();
  if (!site) throw new Error("createDiveSite: insert returned no row");
  if (input.creatures) await replaceDiveSiteCreatures(db, input.shopId, site.id, input.creatures);
  return site;
}

/** The planning-note columns to write: none (unmanaged or unchanged), all null (cleared), or all three stamped now. */
async function planningNoteWrite(
  db: DbExecutor,
  shopId: string,
  siteId: string,
  note: DiveSiteInput["planningNote"],
  now: Date = nowDate(),
) {
  if (!note) return {};
  const words = note.words.trim();
  if (!words) {
    return { planningNote: null, planningNoteAt: null, planningNoteByPersonId: null };
  }
  const [current] = await db
    .select({ planningNote: diveSites.planningNote })
    .from(diveSites)
    .where(and(eq(diveSites.id, siteId), eq(diveSites.shopId, shopId)))
    .limit(1);
  if (current?.planningNote === words) return {};
  return { planningNote: words, planningNoteAt: now, planningNoteByPersonId: note.byPersonId };
}

export async function editDiveSite(
  db: DbExecutor,
  shopId: string,
  siteId: string,
  input: DiveSiteInput,
  options: { expectedVersion?: number | null } = {},
) {
  const expected = options.expectedVersion;
  // The stamp moves only when the words do, or a depth fix would reset the note's ninety days.
  const planningNote = await planningNoteWrite(db, shopId, siteId, input.planningNote);
  const [site] = await db
    .update(diveSites)
    .set({
      ...planningNote,
      // Every writer of this prose bumps it, or the editor's next save silently reverts.
      rowVersion: sql`${diveSites.rowVersion} + 1`,
      name: input.name,
      description: input.description || null,
      locationName: input.locationName || null,
      forecastLatitude: input.forecastLatitude ?? null,
      forecastLongitude: input.forecastLongitude ?? null,
      tideStationId: input.tideStationId || null,
      // Cleared in the statement that moves the id, so a confirmation never follows a retyped station.
      tideStationConfirmed: confirmedStationWrite(input),
      tidePreference: input.tidePreference ?? "any",
      satelliteImageUrl: input.satelliteImageUrl || null,
      routeImageUrl: input.routeImageUrl || null,
      imageUrls: input.imageUrls ?? [],
      marineLife: input.marineLife || null,
      marineLifeDescription: input.marineLifeDescription || null,
      difficultyLevel: input.difficultyLevel ?? null,
      snorkelSuitable: input.snorkelSuitable ?? null,
      depthRange: input.depthRange || null,
      // An omitted depth clears the column.
      maxDepthMeters: input.maxDepthMeters ?? null,
      depthMinMeters: input.depthMinMeters ?? null,
      expectedBottomTimeMinutes: input.expectedBottomTimeMinutes ?? null,
      currentNote: input.currentNote || null,
      divePlan: input.divePlan || null,
      conservationNote: input.conservationNote || null,
      fitTone: input.fitTone ?? null,
      fitNote: input.fitNote || null,
      // Undefined leaves the heading alone, as `creatures` leaves the guide.
      fieldGuideTipsHeading:
        input.fieldGuideTipsHeading === undefined ? undefined : input.fieldGuideTipsHeading || null,
      landmarks: input.landmarks ?? [],
      minimumCertificationLevel: input.minimumCertificationLevel ?? null,
      requiredSpecialties: input.requiredSpecialties ?? [],
      requiresNitrox: input.requiresNitrox ?? false,
      routePoints: input.routePoints ?? [],
      routeLabel: input.routeLabel || null,
      routeNote: input.routeNote || null,
      routeZoom: input.routeZoom ?? DEFAULT_ROUTE_ZOOM,
      // A normal save supersedes the one-time inverse of a template pull. This
      // prevents a later Undo from clobbering edits made after the pull.
      templateUpdateUndo: null,
    })
    .where(
      and(
        eq(diveSites.id, siteId),
        eq(diveSites.shopId, shopId),
        isNull(diveSites.deletedAt),
        // Optimistic lock on the row's edit generation, checked in the same statement.
        // A null input allows: a page rendered by the previous release sends no field.
        expected === null || expected === undefined
          ? undefined
          : eq(diveSites.rowVersion, expected),
      ),
    )
    .returning();
  if (!site) return null;
  // Undefined leaves the guide alone (CSV import); an empty array clears it.
  if (input.creatures) await replaceDiveSiteCreatures(db, shopId, siteId, input.creatures);
  return site;
}

/** `createDiveSite` for the staff form: a taken name comes back as `SITE_NAME_TAKEN`. */
export async function createDiveSiteForForm(db: DbExecutor, input: DiveSiteInput) {
  const allowed = await formFieldGuide(db, input.shopId, input);
  return refusingNameClash(db, (savepoint) => createDiveSite(savepoint, allowed));
}

/** The field guide is a Features switch: off, a save writes neither species nor tips heading, and the guide is kept. */
async function formFieldGuide(
  db: DbExecutor,
  shopId: string,
  input: DiveSiteInput,
): Promise<DiveSiteInput> {
  if (await fieldGuideOn(db, shopId)) return input;
  const { creatures: _creatures, fieldGuideTipsHeading: _tipsHeading, ...rest } = input;
  return rest;
}

export async function fieldGuideOn(db: DbExecutor, shopId: string): Promise<boolean> {
  const [shop] = await db
    .select({ on: shops.fieldGuideEnabled })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  return shop?.on === true;
}

/** Another save moved the briefing on first: refused, never merged; the form keeps the staffer's values and offers a reload. */
export const SITE_EDIT_CONFLICT = "conflict";

/** `editDiveSite` for the form a staffer types into. See `createDiveSiteForForm`. */
export async function editDiveSiteForForm(
  db: DbExecutor,
  shopId: string,
  siteId: string,
  input: DiveSiteInput,
  options: { expectedVersion?: number | null } = {},
) {
  const allowed = await formFieldGuide(db, shopId, input);
  const written = await refusingNameClash(db, (savepoint) =>
    editDiveSite(savepoint, shopId, siteId, allowed, options),
  );
  if (written !== null) return written;
  // Matched nothing: gone, or the generation moved. Scoped by `shopId`, so another shop's id reads as missing.
  const [current] = await db
    .select({ id: diveSites.id })
    .from(diveSites)
    .where(and(eq(diveSites.id, siteId), eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)))
    .limit(1);
  return current && options.expectedVersion !== null && options.expectedVersion !== undefined
    ? SITE_EDIT_CONFLICT
    : null;
}

/** Keep historical trip briefings intact while removing a site from new-trip pickers. */
export async function deleteDiveSite(db: AppDb, shopId: string, siteId: string) {
  return db.transaction(async (tx) => {
    const [site] = await tx
      .update(diveSites)
      .set({ deletedAt: nowDate() })
      .where(
        and(eq(diveSites.id, siteId), eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)),
      )
      .returning({ id: diveSites.id });
    // Its Spanish briefing goes with it: nothing would show it again.
    if (site) await forgetTranslationsOf(tx, shopId, "dive_site", site.id);
    return Boolean(site);
  });
}

export async function listDiveSiteCreatures(db: DbExecutor, shopId: string, siteId: string) {
  return (
    db
      .select()
      .from(diveSiteCreatures)
      .where(and(eq(diveSiteCreatures.shopId, shopId), eq(diveSiteCreatures.diveSiteId, siteId)))
      // Saved order; `id` keeps it total within one batch.
      .orderBy(asc(diveSiteCreatures.position), asc(diveSiteCreatures.id))
  );
}

/** Replace a site's field guide: delete-then-insert, safe because nothing references creature rows (ADR 20260813-marine-life-is-diveday-copy). */
export async function replaceDiveSiteCreatures(
  db: DbExecutor,
  shopId: string,
  siteId: string,
  species: readonly MarineLifeSlug[],
): Promise<void> {
  await db
    .delete(diveSiteCreatures)
    .where(and(eq(diveSiteCreatures.shopId, shopId), eq(diveSiteCreatures.diveSiteId, siteId)));
  if (species.length === 0) return;
  await db.insert(diveSiteCreatures).values(
    species.map((slug, index) => ({
      shopId,
      diveSiteId: siteId,
      catalogSlug: slug,
      position: index,
    })),
  );
}

/**
 * Each site's field guide, in saved order; a site with none is absent.
 * Every site is absent while the shop's field guide is off; the rows stay.
 */
export async function listSiteFieldGuides(db: AppDb, shopId: string, siteIds: string[]) {
  const unique = [...new Set(siteIds)];
  const bySite = new Map<string, (typeof diveSiteCreatures.$inferSelect)[]>();
  if (unique.length === 0) return bySite;
  // The switch rides in the same statement: this sits on the public trip page's one wave.
  const rows = await db
    .select(getTableColumns(diveSiteCreatures))
    .from(diveSiteCreatures)
    .innerJoin(
      shops,
      and(eq(shops.id, diveSiteCreatures.shopId), eq(shops.fieldGuideEnabled, true)),
    )
    .where(and(eq(diveSiteCreatures.shopId, shopId), inArray(diveSiteCreatures.diveSiteId, unique)))
    .orderBy(asc(diveSiteCreatures.position), asc(diveSiteCreatures.id));
  for (const row of rows) {
    bySite.set(row.diveSiteId, [...(bySite.get(row.diveSiteId) ?? []), row]);
  }
  return bySite;
}

/** The public briefing's field guide for every dive of a day, in one query. */
export async function listDiveSiteBriefingExtras(
  db: AppDb,
  shopId: string,
  siteIds: string[],
): Promise<{
  creatures: Map<string, Awaited<ReturnType<typeof listDiveSiteCreatures>>>;
}> {
  return { creatures: await listSiteFieldGuides(db, shopId, siteIds) };
}

/** Public dive-site pages the sitemap may name, for listed non-demo shops (ADR 20260813-search-listing-is-a-choice). */
// no-shop-ok: public or platform-wide: listed shops, the sitemap, the catalog, links no shop holds
export async function listDiveSitesForSitemap(
  db: AppDb,
  now: Date = nowDate(),
): Promise<{ shopSlug: string; siteSlug: string }[]> {
  const rows = await db
    .select({
      shopSlug: shops.slug,
      siteSlug: diveSites.slug,
      timezone: shops.timezone,
      closedFrom: diveSites.closedFrom,
      closedUntil: diveSites.closedUntil,
    })
    .from(diveSites)
    .innerJoin(shops, eq(shops.id, diveSites.shopId))
    .where(
      and(
        isNull(diveSites.deletedAt),
        eq(shops.isDemo, false),
        isNull(shops.searchListingOptOutAt),
      ),
    );
  // A site closed on its shop's today has no public page.
  return rows
    .filter(
      (row) =>
        !serviceWindowCoversInstant(
          serviceWindowFrom(row.closedFrom, row.closedUntil, null),
          now,
          row.timezone,
        ),
    )
    .map(({ shopSlug, siteSlug }) => ({ shopSlug, siteSlug }));
}
