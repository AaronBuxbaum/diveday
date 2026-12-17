import {
  and,
  asc,
  count,
  eq,
  exists,
  getTableColumns,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import { violatesUniqueIndex } from "@/db/platform/query-helpers";
import {
  bookings,
  type DiveSiteFitTone,
  type DiveSpecialty,
  diveSiteCreatures,
  diveSites,
  globalDiveSites,
  globalDiveSiteVersions,
  shops,
  tripDives,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { forgetTranslationsOf } from "@/db/shop-setup/shop-text-translations";
import { notRehearsal } from "@/db/trips/trips-live";
import {
  liveBookingJoin,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
} from "@/db/trips/trips-queries";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import { containsPattern } from "@/lib/platform/like-pattern";
import { sellableSeats } from "@/lib/safety/boat-safety";
import type { DepthUnit } from "@/lib/sites/depth-units";
import {
  type DiveSiteDifficulty,
  SITE_LIBRARY_GROUPS,
  type SiteLibraryGroupLabel,
} from "@/lib/sites/dive-site-difficulty";
import { type DiveSiteLandmark, parseDiveSiteLandmarks } from "@/lib/sites/dive-site-landmarks";
import { DEFAULT_ROUTE_ZOOM, type RoutePoint } from "@/lib/sites/dive-site-route";
import { diveSiteSlugFrom } from "@/lib/sites/dive-site-slug";
import {
  type DiveSiteTemplateUndo,
  type DiveSiteTemplateUpdateMode,
  diveSiteTemplateDiff,
  diveSiteTemplateSnapshot,
  diveSiteTemplateSnapshotFromSite,
  mergedDiveSiteTemplateSnapshot,
} from "@/lib/sites/dive-site-template-sync";
import type { DiveMode } from "@/lib/sites/diver-planning";
import { isMarineLifeSlug, type MarineLifeSlug } from "@/lib/sites/marine-life-catalog";
import { briefingInUnit, SITE_PROSE_FIELDS, siteProseInUnit } from "@/lib/sites/site-prose-units";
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
  landmarks?: DiveSiteLandmark[] | string[];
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
      description: sql<
        string | null
      >`substring(coalesce(nullif(${diveSites.description}, ''), ${diveSites.currentNote}) from 1 for 360)`,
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
async function availableSiteSlug(db: DbExecutor, shopId: string, name: string): Promise<string> {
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

async function fieldGuideOn(db: DbExecutor, shopId: string): Promise<boolean> {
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

/** Copying makes an independent briefing; edits never surprise another charter. */
export async function copyDiveSite(db: AppDb, shopId: string, siteId: string, name: string) {
  const source = await getDiveSite(db, shopId, siteId);
  if (!source) return null;
  // The field guide travels with the copy.
  const sourceCreatures = await listDiveSiteCreatures(db, shopId, siteId);
  return createDiveSite(db, {
    creatures: sourceCreatures
      .map((creature) => creature.catalogSlug ?? "")
      .filter(isMarineLifeSlug),
    shopId,
    name,
    description: source.description ?? undefined,
    locationName: source.locationName ?? undefined,
    forecastLatitude: source.forecastLatitude,
    forecastLongitude: source.forecastLongitude,
    // Carried so the copy keeps its tide line.
    tideStationId: source.tideStationId,
    tidePreference: source.tidePreference,
    // The acknowledgement travels with the pairing it answered.
    tideStationConfirmed: source.tideStationConfirmed,
    satelliteImageUrl: source.satelliteImageUrl ?? undefined,
    routeImageUrl: source.routeImageUrl ?? undefined,
    imageUrls: source.imageUrls,
    marineLife: source.marineLife ?? undefined,
    marineLifeDescription: source.marineLifeDescription ?? undefined,
    difficultyLevel: source.difficultyLevel,
    snorkelSuitable: source.snorkelSuitable,
    depthRange: source.depthRange ?? undefined,
    maxDepthMeters: source.maxDepthMeters,
    depthMinMeters: source.depthMinMeters,
    expectedBottomTimeMinutes: source.expectedBottomTimeMinutes,
    currentNote: source.currentNote ?? undefined,
    divePlan: source.divePlan ?? undefined,
    fitTone: source.fitTone,
    fitNote: source.fitNote ?? undefined,
    fieldGuideTipsHeading: source.fieldGuideTipsHeading ?? undefined,
    landmarks: source.landmarks,
    minimumCertificationLevel: source.minimumCertificationLevel,
    requiredSpecialties: source.requiredSpecialties,
    requiresNitrox: source.requiresNitrox,
    routePoints: source.routePoints,
    routeLabel: source.routeLabel ?? undefined,
    routeNote: source.routeNote ?? undefined,
    routeZoom: source.routeZoom,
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

/** How many published site templates the "Common dive sites" catalog shows per page. */
const GLOBAL_DIVE_SITE_PAGE_SIZE = PAGE_SIZE.list;

export type GlobalDiveSiteTemplateRow = {
  template: typeof globalDiveSites.$inferSelect;
  version: typeof globalDiveSiteVersions.$inferSelect;
};

export type GlobalDiveSiteTemplatePage = {
  templates: GlobalDiveSiteTemplateRow[];
  /** Shared map cache key for the complete published catalog, independent of this page. */
  mapRevision: string;
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
};

/**
 * The DiveDay catalog, one page at a time (ADR 20260803-one-pagination-model), ordered by unique slug. The count
 * joins the current-version row as the page does, so neither promises a card the other cannot render.
 */
export async function listGlobalDiveSiteTemplates(
  db: AppDb,
  options: {
    page?: number;
    limit?: number;
    /** The search, chips and map area the catalog narrows by, as the library's do. */
    filter?: DiveSiteListFilter;
    /** The reading shop: nearest templates first, measures in its depth unit. */
    shop?: { latitude: number | null; longitude: number | null; depthUnit: DepthUnit };
  } = {},
): Promise<GlobalDiveSiteTemplatePage> {
  const shopCoordinates =
    options.shop?.latitude != null && options.shop.longitude != null
      ? { latitude: options.shop.latitude, longitude: options.shop.longitude }
      : null;
  const currentVersionJoin = and(
    eq(globalDiveSiteVersions.globalDiveSiteId, globalDiveSites.id),
    eq(globalDiveSiteVersions.version, globalDiveSites.currentVersion),
  );

  const matching = globalTemplateMatch(options.filter ?? {});
  let mapRevision = "";
  const paged = await offsetPage({
    page: options.page,
    pageSize: options.limit ?? GLOBAL_DIVE_SITE_PAGE_SIZE,
    countRows: async () => {
      const [counted] = await db
        .select({
          total: sql<number>`count(*) filter (where ${matching})`.mapWith(Number),
          // Versions are immutable, so the map revision hashes identities from the scan the pager already runs.
          mapRevision: sql<string>`md5(coalesce(string_agg(
            ${globalDiveSites.id}::text || ':' || ${globalDiveSites.slug} || ':' ||
            ${globalDiveSites.currentVersion}::text || ':' || ${globalDiveSiteVersions.id}::text,
            ',' order by ${globalDiveSites.id}
          ), ''))`,
        })
        .from(globalDiveSites)
        .innerJoin(globalDiveSiteVersions, currentVersionJoin);
      if (!counted) throw new Error("listGlobalDiveSiteTemplates: catalog summary returned no row");
      mapRevision = counted.mapRevision;
      return counted.total;
    },
    fetchRows: async (offset, limit) => {
      const order = shopCoordinates
        ? asc(
            sql<number>`((${globalDiveSiteVersions.briefing}->>'forecastLatitude')::numeric - ${shopCoordinates.latitude}) * ((${globalDiveSiteVersions.briefing}->>'forecastLatitude')::numeric - ${shopCoordinates.latitude}) + ((${globalDiveSiteVersions.briefing}->>'forecastLongitude')::numeric - ${shopCoordinates.longitude}) * ((${globalDiveSiteVersions.briefing}->>'forecastLongitude')::numeric - ${shopCoordinates.longitude})`,
          )
        : asc(globalDiveSites.slug);

      return db
        .select({ template: globalDiveSites, version: globalDiveSiteVersions })
        .from(globalDiveSites)
        .innerJoin(globalDiveSiteVersions, currentVersionJoin)
        .where(matching)
        .orderBy(order)
        .limit(limit)
        .offset(offset);
    },
  });

  const unit = options.shop?.depthUnit;
  return {
    templates: unit ? paged.rows.map((row) => templateInUnit(row, unit)) : paged.rows,
    mapRevision,
    page: paged.page,
    pageCount: paged.pageCount,
    pageSize: paged.pageSize,
    total: paged.total,
  };
}

/** The library's search and chips over a published briefing; always a condition, since it sits in a `count(*) filter`. */
function globalTemplateMatch(filter: DiveSiteListFilter) {
  const briefing = globalDiveSiteVersions.briefing;
  const like = filter.query?.trim() ? containsPattern(filter.query.trim()) : undefined;
  const latitude = sql`(${briefing}->>'forecastLatitude')::double precision`;
  const longitude = sql`(${briefing}->>'forecastLongitude')::double precision`;
  const conditions = and(
    like
      ? or(sql`${briefing}->>'name' ilike ${like}`, sql`${briefing}->>'locationName' ilike ${like}`)
      : undefined,
    filter.difficulty === "unrated"
      ? sql`${briefing}->>'difficultyLevel' is null`
      : filter.difficulty
        ? sql`${briefing}->>'difficultyLevel' = ${filter.difficulty}`
        : undefined,
    filter.need === "nitrox"
      ? sql`(${briefing}->>'requiresNitrox')::boolean is true`
      : filter.need
        ? sql`${briefing}->'requiredSpecialties' @> ${JSON.stringify([filter.need])}::jsonb`
        : undefined,
    filter.area
      ? sql`${latitude} between ${filter.area.south} and ${filter.area.north} and ${longitude} between ${filter.area.west} and ${filter.area.east}`
      : undefined,
  );
  return conditions ?? sql`true`;
}

/** Every current published template with coordinates, projected to map fields. */
export async function listGlobalDiveSiteMapRows(
  db: AppDb,
  filter: Omit<DiveSiteListFilter, "area"> = {},
) {
  const briefing = globalDiveSiteVersions.briefing;
  return db
    .select({
      templateId: globalDiveSites.id,
      slug: globalDiveSites.slug,
      name: sql<string>`${briefing}->>'name'`,
      locationName: sql<string | null>`${briefing}->>'locationName'`,
      latitude: sql<number>`(${briefing}->>'forecastLatitude')::double precision`,
      longitude: sql<number>`(${briefing}->>'forecastLongitude')::double precision`,
      description: sql<
        string | null
      >`substring(coalesce(nullif(${briefing}->>'description', ''), ${briefing}->>'currentNote') from 1 for 360)`,
      difficultyLevel: sql<DiveSiteDifficulty | null>`${briefing}->>'difficultyLevel'`,
      difficulty: sql<string | null>`${briefing}->>'difficulty'`,
      depthMinMeters: sql<number | null>`(${briefing}->>'depthMinMeters')::double precision`,
      maxDepthMeters: sql<number | null>`(${briefing}->>'maxDepthMeters')::double precision`,
      depthRange: sql<string | null>`${briefing}->>'depthRange'`,
    })
    .from(globalDiveSites)
    .innerJoin(
      globalDiveSiteVersions,
      and(
        eq(globalDiveSiteVersions.globalDiveSiteId, globalDiveSites.id),
        eq(globalDiveSiteVersions.version, globalDiveSites.currentVersion),
      ),
    )
    .where(
      and(
        isNotNull(sql`${briefing}->>'forecastLatitude'`),
        isNotNull(sql`${briefing}->>'forecastLongitude'`),
        globalTemplateMatch(filter),
      ),
    )
    .orderBy(asc(globalDiveSites.slug));
}

/** Published templates the catalog can render: the list's current-version join, so the door's count matches (ADR 20260803-one-pagination-model). */
export async function countGlobalDiveSiteTemplates(db: AppDb): Promise<number> {
  const [counted] = await db
    .select({ total: count() })
    .from(globalDiveSites)
    .innerJoin(
      globalDiveSiteVersions,
      and(
        eq(globalDiveSiteVersions.globalDiveSiteId, globalDiveSites.id),
        eq(globalDiveSiteVersions.version, globalDiveSites.currentVersion),
      ),
    );
  return counted?.total ?? 0;
}

/** One published template by slug at its current version, or null (the caller shows the catalog). */
export async function getGlobalDiveSiteTemplate(
  db: AppDb,
  slug: string,
  /** The reading shop: the preview reads in its unit, as the import will land. */
  shop?: { depthUnit: DepthUnit },
): Promise<GlobalDiveSiteTemplateRow | null> {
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
    .where(eq(globalDiveSites.slug, slug))
    .limit(1);
  if (!row) return null;
  return shop ? templateInUnit(row, shop.depthUnit) : row;
}

/** A template row whose briefing reads in the given unit (`briefingInUnit`). */
function templateInUnit(
  row: GlobalDiveSiteTemplateRow,
  unit: DepthUnit,
): GlobalDiveSiteTemplateRow {
  return {
    ...row,
    version: { ...row.version, briefing: briefingInUnit(row.version.briefing, unit) },
  };
}

/** Current published version for the given templates; empty ids short-circuit. */
export async function currentGlobalDiveSiteVersions(
  db: AppDb,
  templateIds: string[],
): Promise<Map<string, number>> {
  const ids = [...new Set(templateIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: globalDiveSites.id, version: globalDiveSites.currentVersion })
    .from(globalDiveSites)
    .where(inArray(globalDiveSites.id, ids));
  return new Map(rows.map((row) => [row.id, row.version]));
}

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

export type UpcomingSiteTrip = {
  tripId: string;
  title: string;
  startsAt: Date;
  /** What the tide window needs to place the boat at this site (src/features/sites/departure-tides.ts). */
  plannedDives: number;
  diveMode: DiveMode;
};

/** Upcoming departures diving this site, through `trip_dives` (a trip can visit several sites). */
export async function listUpcomingTripsForSite(
  db: AppDb,
  shopId: string,
  diveSiteId: string,
  now: Date = nowDate(),
): Promise<UpcomingSiteTrip[]> {
  const rows = await db
    .selectDistinct({
      tripId: trips.id,
      title: trips.title,
      startsAt: trips.startsAt,
      plannedDives: trips.plannedDives,
      diveMode: trips.diveMode,
    })
    .from(tripDives)
    // diveday:allow-rehearsal: the staff site page; a rehearsal is staff's own.
    .innerJoin(trips, eq(trips.id, tripDives.tripId))
    .where(
      and(
        eq(tripDives.diveSiteId, diveSiteId),
        eq(trips.shopId, shopId),
        ne(trips.status, "cancelled"),
        gte(trips.startsAt, now),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  return rows;
}

/**
 * A departure a diver can still buy a seat on, as the public site page lists it.
 *
 * Why, at length: `docs/engineering/code-notes/db-sites-dive-sites.md`, "UpcomingSiteDeparture".
 */
export type UpcomingSiteDeparture = {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  /** The seats on sale: the departure's own, capped at its boat's certificate. */
  capacity: number;
  booked: number;
};

export async function listUpcomingDeparturesForSite(
  db: AppDb,
  shopId: string,
  diveSiteId: string,
  now: Date = nowDate(),
): Promise<UpcomingSiteDeparture[]> {
  const rows = await db
    .select({
      id: tripsWithDeleted.id,
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      endsAt: tripsWithDeleted.endsAt,
      capacity: tripsWithDeleted.capacity,
      booked: count(bookings.id),
      certifiedPassengers: tripBoatCertifiedPassengers(tripsWithDeleted),
      boatCapacity: tripBoatCapacity(tripsWithDeleted),
      assignedCrewCount: tripAssignedCrewCount(tripsWithDeleted),
    })
    .from(tripsWithDeleted)
    .leftJoin(bookings, liveBookingJoin(tripsWithDeleted))
    .where(
      and(
        and(
          notRehearsal(tripsWithDeleted),
          eq(tripsWithDeleted.shopId, shopId),
          eq(tripsWithDeleted.status, "scheduled"),
          eq(tripsWithDeleted.isPrivate, false),
          gte(tripsWithDeleted.startsAt, new Date(now.getTime() - 60 * 60 * 1000)),
          exists(
            db
              .select({ one: sql`1` })
              .from(tripDives)
              .where(
                and(
                  eq(tripDives.tripId, tripsWithDeleted.id),
                  eq(tripDives.diveSiteId, diveSiteId),
                ),
              ),
          ),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
  // A diver-only read: `capacity` here is the seats on sale.
  return rows.map(({ certifiedPassengers, ...row }) => ({
    ...row,
    capacity: sellableSeats(
      row.capacity,
      certifiedPassengers,
      row.boatCapacity,
      row.assignedCrewCount,
    ),
  }));
}

/** Public dive-site pages the sitemap may name, for listed non-demo shops (ADR 20260813-search-listing-is-a-choice). */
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
  return (db as AppDb).transaction(async (tx) => {
    const sites = await tx
      .select()
      .from(diveSites)
      .where(and(eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)))
      .orderBy(diveSites.name)
      .for("update");
    let converted = 0;
    const leftAloneNames: string[] = [];
    // A site the conversion cannot vouch for (hand-written, or its source
    // version is gone) is left whole; it is named when it says a measure.
    const namesMeasure = (site: (typeof sites)[number]) =>
      [
        ...SITE_PROSE_FIELDS.map((field) => site[field]),
        ...parseDiveSiteLandmarks(site.landmarks).map((l) => l.note),
      ].some((text) => typeof text === "string" && siteProseInUnit(text, to) !== text);
    for (const site of sites) {
      const [source] =
        site.sourceTemplateId && site.sourceTemplateVersion != null
          ? await tx
              .select({ briefing: globalDiveSiteVersions.briefing })
              .from(globalDiveSiteVersions)
              .where(
                and(
                  eq(globalDiveSiteVersions.globalDiveSiteId, site.sourceTemplateId),
                  eq(globalDiveSiteVersions.version, site.sourceTemplateVersion),
                ),
              )
              .limit(1)
          : [];
      if (!source) {
        if (namesMeasure(site)) leftAloneNames.push(site.name);
        continue;
      }
      const before = briefingInUnit(source.briefing, from);
      const after = briefingInUnit(source.briefing, to);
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

export async function importGlobalDiveSiteTemplate(db: AppDb, shopId: string, templateId: string) {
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
    .where(eq(globalDiveSites.id, templateId))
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
