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
} from "@/db/schema";
import { forgetTranslationsOf } from "@/db/shop-setup/shop-text-translations";
import { liveTrip, notRehearsal } from "@/db/trips/trips-live";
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
import { briefingInUnit, SITE_PROSE_FIELDS, siteProseInUnit } from "@/lib/sites/site-prose-units";
import type { TidePreference } from "@/lib/sites/tides";
import { nowDate } from "@/lib/time/clock";
import { serviceWindowCoversInstant, serviceWindowFrom } from "@/lib/trips/service-window";
import { isMarineLifeSlug, type MarineLifeSlug } from "./marine-life-catalog";

export type DiveSiteInput = {
  shopId: string;
  name: string;
  description?: string;
  locationName?: string;
  forecastLatitude?: number | null;
  forecastLongitude?: number | null;
  /** The NOAA station this site's tide is read against; null/undefined says nothing about the tide. */
  tideStationId?: string | null;
  /**
   * Whether the shop has said it meant that station, distance and all (issue
   * #1731). Never written as given: `confirmedStationWrite` below lands it as
   * true only for the pairing the row already holds.
   */
  tideStationConfirmed?: boolean;
  /**
   * When the site dives best. Omitting it writes `"any"` rather than leaving
   * the stored value standing -- this module overwrites every field it is
   * given, the way `locationName` does, and the comment used to promise a
   * partial update the two writers never performed.
   */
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

  /** The shop's own words about depth; the two numbers below carry the range. */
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
  /**
   * The species this site's field guide shows, in order — replaced wholesale on
   * every save, since it is a list the staffer edits as one thing and a diff
   * would only be a slower way to reach the same rows. Undefined leaves the
   * existing guide alone, which is what a caller that does not manage creatures
   * (the CSV import, a copy) means.
   */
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
  /**
   * **The shop's own note about running this site** (issue #1204), with the
   * staffer writing it. Undefined leaves whatever is on the row alone, which is
   * what a caller that does not manage the note means (the CSV import, a
   * template pull, a copy).
   *
   * The stamp moves only when the words change — re-saving a briefing must not
   * refresh a note nobody re-thought, or the ninety-day window would reset
   * every time somebody corrected a depth.
   */
  planningNote?: { words: string; byPersonId: string };
};

export async function listDiveSites(db: AppDb, shopId: string) {
  return db
    .select()
    .from(diveSites)
    .where(and(eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)))
    .orderBy(asc(diveSites.name));
}

/** How many live sites a shop has, without loading their briefings. */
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

/**
 * The sites that answer "how long is a dive here?" for themselves, name and
 * minutes, alphabetically.
 *
 * `expected_bottom_time_minutes` overrides `shops.bottom_time_minutes` wherever
 * the dock-day rhythm is laid over a departure, and until this reader existed
 * the number could not be seen from anywhere except the one box that wrote it —
 * least of all from Settings, whose preview of the shop's own rhythm is exactly
 * the thing an override contradicts.
 *
 * A shop that has overridden nothing gets an empty list, and the surface renders
 * nothing extra.
 */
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

/**
 * Where this shop dives, as one coordinate — the anchor the settings address
 * search ranks its suggestions around.
 *
 * A shop's storefront is near the water it takes people to, so its own dive
 * sites are the best position this app already holds; nothing else in the
 * schema carries a lat/lng for a shop. The forecast coordinate is staff-chosen
 * and already trusted to fetch that site's marine forecast, so it is a real
 * point rather than an inference.
 *
 * Returns null when the shop has no site with both coordinates — a brand-new
 * shop, or one that has only named its sites. The caller falls back to an
 * unbiased search (`WORLD_BOUNDING_BOX` in `src/lib/shop-setup/address-lookup.ts`) rather
 * than inventing a centre.
 *
 * Ordered by name, so the same shop gets the same anchor on every keystroke:
 * a bias that wobbles between sites would reshuffle a list the staffer is
 * mid-way through reading.
 */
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

/**
 * The conditions a search and its chips put on the shop's own sites, shared by
 * the list and the map so a chip that narrows the rows narrows the pins too.
 */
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

/**
 * One screenful of the library, searchable. A shop that has been running for
 * years holds far more sites than fit on a page, and the library rendered every
 * one of them as a card with no way to find anything except scrolling.
 *
 * The library page reads through here. Editors needing briefing fields keep
 * `listDiveSites`; name-only pickers use `listDiveSiteNames`. Both unpaged
 * readers return every live site because a site select cannot page.
 *
 * The name half of the search rides `dive_sites_name_trgm_idx` (the GIN
 * trigram index the command palette added); the location half is a scan
 * within one shop's rows, which is the right trade at a library's scale —
 * a second trigram index would cost every write to buy nothing measurable.
 */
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
  // Through the shared `offsetPage` rather than its own arithmetic: this used
  // to clamp `?page=0`/`-3`/`abc` itself but had no answer for a page *past*
  // the end, so a bookmarked `?page=9` on a library that shrank to four pages
  // rendered an empty table under "Page 9 of 4". Landing on the last real page
  // is the rule for every paged staff list (ADR 20260803-one-pagination-model),
  // and it belongs in one place.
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
        // **Group-major, then name** — the library renders as one grouped
        // ledger (ADR 20260827-the-shops-shelves), and grouping composes with
        // the Pager rather than replacing it: sorting by the group first is
        // what stops a group's rows interleaving across a page boundary, so a
        // heading re-rendered on page 2 is the continuation of the same group
        // rather than a second appearance of it.
        //
        // `difficulty_level` is a Postgres enum, which sorts by *declaration*
        // order — the same `DIVE_SITE_DIFFICULTIES` order the grouping in
        // `groupSiteLibrary` reads, so the two cannot drift — and an `asc`
        // sort puts NULL last, which is exactly where the unrated group
        // belongs. Easiest first, unrated at the tail, without a CASE.
        //
        // `dive_sites_shop_name_unique` already makes the name a total order
        // within a shop, so no row can land on two pages or on none; `id` is the
        // belt-and-braces tiebreak that keeps that true if the index is ever
        // relaxed (e.g. to let an archived site free its name).
        .orderBy(asc(diveSites.difficultyLevel), asc(diveSites.name), asc(diveSites.id))
        .limit(limit)
        .offset(offset),
  });
}

/**
 * Small, shop-scoped map records for every live site with coordinates. This
 * ignores the library's page and the map's own area, but follows its search
 * and chips: the pins are the sites the list could show, not a second reading.
 * Long free-text copy is capped so a large library does not ship every full
 * briefing just to draw pins.
 */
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
 * One page of the library, filed under the collection's own shared fact:
 * how demanding the site is (ADR 20260827-the-shops-shelves, the library
 * pattern — "grouped rows by the collection's own shared fact").
 *
 * Grouping by `difficulty_level` and never by `siteFit`: the fit sniff yields a
 * *tone* (demanding / welcoming / unknown) read off free text a shop wrote for
 * another purpose, so it cannot honestly place a site in a level the shop did
 * not choose. A site with no chosen level lands in `unrated`, last — an honest
 * "nobody has said", not a guess.
 *
 * A pure re-file of rows the query already ordered, so it needs no database and
 * `SiteLibraryLedger.test.tsx` can pin the order of the groups directly. Empty
 * groups never render: a shop with no advanced sites has no Advanced heading.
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
  // Canonical order rather than encounter order: the query already sorts
  // group-major, and re-deriving the order here means a caller that hands rows
  // over in any other order still gets easiest-first rather than whatever the
  // rows happened to arrive in.
  return SITE_LIBRARY_GROUPS.flatMap((label) => {
    const sites = buckets.get(label);
    return sites && sites.length > 0 ? [{ label, sites }] : [];
  });
}

/**
 * How many sites the shop holds, over the whole library rather than the page
 * being shown — the library page asks it exactly one question, "is there
 * anything here at all?", and a search that narrows the table to nothing must
 * not answer it "no".
 *
 * It used to return three counters, for an overview strip of tiles above the
 * list; the tiles are gone (issue #608) and so are the two aggregates only
 * they read.
 */
export async function diveSiteLibrarySize(db: AppDb, shopId: string) {
  const [row] = await db
    .select({ total: count() })
    .from(diveSites)
    .where(and(eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)));
  return row?.total ?? 0;
}

/**
 * The site a public `/s/<shop>/sites/<segment>` URL names, or null (N-48).
 *
 * Scoped to the shop and to live rows, like {@link getDiveSite} beside it: a
 * deleted site keeps its slug so nothing rewrites history, but its page is
 * gone, and a segment that belongs to another shop's site is not this shop's
 * to render.
 */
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

/**
 * What a site write answers with when the shop already holds that name.
 *
 * A code, never a sentence, like everything else `src/db` returns — the two
 * site forms map it to their own message key.
 */
export const SITE_NAME_TAKEN = "name_taken";

/** A site write's outcome, or the one collision the database decides. */
export type DiveSiteWrite<T> = T | typeof SITE_NAME_TAKEN;

/**
 * Run one site write, converting `dive_sites_shop_name_unique` into an answer.
 *
 * The (shop_id, name) index is the one rule a form parse cannot check: it takes
 * the whole shop's library to know, and a concurrent save could take the name
 * in the gap between a read and the write anyway. So the database is the
 * arbiter, and this turns its refusal into a value the caller can word.
 *
 * Matched by **index name** rather than by SQLSTATE alone: a site write also
 * touches `dive_site_creatures`, and a 23505 from anywhere else is a bug that
 * must keep travelling rather than be reported to a staffer as a name clash.
 *
 * Unhandled, this was a 500: a real 2026-08-14 production save of "Christ of
 * the Abyss" threw out of the server action and took twenty fields of typing
 * with it. Note the index does not exclude archived sites, so the name can be
 * held by a row the staffer cannot see — which is why the wording names them.
 */
export async function refusingNameClash<T>(
  db: DbExecutor,
  write: (db: DbExecutor) => Promise<T>,
): Promise<DiveSiteWrite<T>> {
  try {
    // In its own savepoint (a transaction when `db` is not one), so a clash
    // rolls back only this write and a caller's transaction stays usable: a
    // bare 23505 there aborts it (issue #2295, the #1769 pattern).
    return await db.transaction((savepoint) => write(savepoint));
  } catch (error) {
    if (violatesUniqueIndex(error, "dive_sites_shop_name_unique")) return SITE_NAME_TAKEN;
    throw error;
  }
}

/**
 * The site's public URL segment, unique among this shop's live sites.
 *
 * Read-then-mint rather than a retry on the index: two sites racing for one
 * segment needs two *different* names that fold to the same slug, which the
 * `(shop_id, name)` unique index above already makes vanishingly rare — and
 * unlike a name clash there is nothing for a staffer to do about it, so it is
 * resolved here rather than reported (`src/lib/sites/dive-site-slug.ts`).
 */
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

/**
 * **What `tide_station_confirmed` is allowed to become, given the id this
 * write carries** — issue #1731, ADR 20260907-noaa-tide-predictions'
 * 2026-09-10 amendment.
 *
 * The acknowledgement answers one *pairing*: this site's coordinates against
 * this station's position. The editor posts the id and the tick in the same
 * submission, so a staffer who acknowledged Galveston and then mistyped seven
 * different digits would otherwise carry the acknowledgement onto a station
 * nobody has looked at — and the prompt that exists to catch that typo would
 * never render again.
 *
 * So the tick survives only where the id does not move: `false` outright when
 * nothing is claimed or the site has no station at all, and otherwise a
 * comparison evaluated **inside the `UPDATE`** against the id the row still
 * holds. One statement rather than read-then-write, so a concurrent save
 * cannot land in the gap.
 *
 * It lives here rather than in `parseDiveSiteForm` on purpose: a caller that
 * never sees the form — a copy, an import, a test — cannot skip a rule the
 * writer applies.
 */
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
      // No stored id to compare against on an insert — the pairing and the
      // answer to it are written in the same statement, so they cannot
      // disagree. A tick with no station is dropped rather than stored: it
      // would suppress nothing and read in the export as an answer to a
      // question nobody asked.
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
      // Spelled out rather than carried by the spread above: the input holds
      // the note and its author as one object, and the row holds three columns
      // that have to move together (issue #1204).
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

/**
 * The three planning-note columns a save should write, or nothing at all.
 *
 * Three answers: the caller does not manage the note (undefined — leave the
 * row alone), the note is cleared (all three null), or the words changed (all
 * three written, stamped now and attributed to whoever typed them). A note
 * that came back exactly as stored is the fourth case and it deliberately
 * writes nothing, which is what keeps the ninety-day window measuring the note
 * rather than the last time anybody pressed Save.
 */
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
  // **The stamp moves only when the words do** (issue #1204). Read first,
  // compare, and leave all three columns untouched when the note came back
  // byte-identical — otherwise every correction to a depth would reset the
  // ninety days a planning note is shown for.
  const planningNote = await planningNoteWrite(db, shopId, siteId, input.planningNote);
  const [site] = await db
    .update(diveSites)
    .set({
      ...planningNote,
      // Every writer that rewrites this row's prose bumps it, not only this
      // one — a template pull that leaves the number alone hands the editor's
      // next save the same silent revert this exists to refuse.
      rowVersion: sql`${diveSites.rowVersion} + 1`,
      name: input.name,
      description: input.description || null,
      locationName: input.locationName || null,
      forecastLatitude: input.forecastLatitude ?? null,
      forecastLongitude: input.forecastLongitude ?? null,
      tideStationId: input.tideStationId || null,
      // **Cleared by the same statement that moves the id** (issue #1731).
      // `confirmedStationWrite` compares the incoming id against the one the
      // row still holds, so an acknowledgement can never follow a station a
      // staffer has just retyped.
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
      // `?? null` rather than `|| null`: 0 is not a real site depth, but the
      // distinction still matters — an omitted field clears the column, which
      // is how a shop takes a depth back off a site.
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
      // Same `??`/`||` split as the fields above: an omitted route clears the
      // line off the site, which is how a shop takes one back down.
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
        // **The row's edit generation, as the writer's page last saw it.** The
        // check and the write are one statement, so nothing can slip between
        // them.
        //
        // A null *input* means allow, which is about the page and not the row:
        // a page the previous release rendered, still open in a tab across a
        // deploy, sends no hidden field at all. That window recurs on every
        // deploy, so this stays.
        expected === null || expected === undefined
          ? undefined
          : eq(diveSites.rowVersion, expected),
      ),
    )
    .returning();
  if (!site) return null;
  // Only when the caller manages the guide. An undefined list means "leave it
  // alone", which is what the CSV import and any other partial writer means —
  // an empty array is the staffer clearing the guide, and those are different
  // things.
  if (input.creatures) await replaceDiveSiteCreatures(db, shopId, siteId, input.creatures);
  return site;
}

/**
 * `createDiveSite` for the form a staffer types into: a name the shop already
 * holds comes back as `SITE_NAME_TAKEN` to be worded, rather than thrown.
 *
 * The bare writers above stay as they are, because their two internal callers —
 * "Copy and tailor" and the template import — each pick a free name for
 * themselves (`availableSiteName`) and have nothing to say to a staffer if that
 * ever loses a race.
 */
export async function createDiveSiteForForm(db: DbExecutor, input: DiveSiteInput) {
  const allowed = await formFieldGuide(db, input.shopId, input);
  return refusingNameClash(db, (savepoint) => createDiveSite(savepoint, allowed));
}

/**
 * **The field guide is a Features switch.** Off, the form draws no field-guide
 * section, so a save writes neither its species nor its tips heading: the
 * guide is kept as it was, whatever a post carries, and comes back when the
 * switch does. The site itself saves as usual.
 */
async function formFieldGuide(
  db: DbExecutor,
  shopId: string,
  input: DiveSiteInput,
): Promise<DiveSiteInput> {
  if (await fieldGuideOn(db, shopId)) return input;
  const { creatures: _creatures, fieldGuideTipsHeading: _tipsHeading, ...rest } = input;
  return rest;
}

/** Whether the shop keeps a field guide (the Features page). */
async function fieldGuideOn(db: DbExecutor, shopId: string): Promise<boolean> {
  const [shop] = await db
    .select({ on: shops.fieldGuideEnabled })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  return shop?.on === true;
}

/**
 * What a site write answers with when someone else saved the briefing first.
 *
 * A briefing posts its *whole* page, so two staffers with it open do not
 * overwrite one field between them: the second save reverts every section to
 * whatever the row held when that tab opened. It used to do that silently, and
 * the first writer's afternoon was gone with no record it had existed (issue
 * #820).
 *
 * **Refused, never merged.** Resolution is a merge UI and this does not need
 * one: the form keeps every value the staffer typed and offers a reload.
 */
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
  // The write matched nothing. Either the site is gone (or another shop's), or
  // the generation moved on — and those want different answers, so ask which.
  // Scoped by `shopId` like every other read here: another shop's id reports as
  // missing, so this cannot be used to learn that a row exists.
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
  // The field guide travels with the copy. A "copy and tailor" that produced a
  // site with the same reef and no species on it was handing the staffer half
  // the briefing back to retype.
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
    // Carried for the same reason the forecast point above it is: a copy that
    // silently drops them leaves the new row with no station and `"any"`, and
    // the shop has no way to see that the tide line stopped rendering.
    tideStationId: source.tideStationId,
    tidePreference: source.tidePreference,
    // The acknowledgement travels because the *pairing* does: a copy carries
    // this row's coordinates and this row's station verbatim, so the question
    // the shop already answered is the same question, and dropping the answer
    // would put the prompt back on a site nothing about has changed.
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
      // The order the shop put them in. Unordered, this query returned whatever
      // the planner produced, so a briefing could reshuffle its own field guide
      // between two renders of the same page; `id` is the tiebreak that keeps the
      // order total for rows written in one batch at the same position.
      .orderBy(asc(diveSiteCreatures.position), asc(diveSiteCreatures.id))
  );
}

/**
 * Replace one site's whole field guide with the species the staffer just chose.
 *
 * Delete-then-insert rather than a per-row diff: the editor hands back the list
 * as one value (order included), so matching rows up would be a slower route to
 * the same end state. Creature rows carry nothing anyone can reference — no
 * booking, no readiness, no audit trail hangs off one — so replacing them loses
 * nothing, which is exactly why they are safe to treat this way and the site
 * row itself is not.
 *
 * A row is a slug and a position. The words are DiveDay's and are resolved per
 * reader at render (ADR 20260813-marine-life-is-diveday-copy).
 */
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
 * Each site's stored field guide, for several sites at once.
 *
 * Rows come back in their saved order, grouped by site. A site with no guide is
 * simply absent from the map rather than present and empty — "this site has
 * nothing to show" and "this site was never asked about" are the same answer to
 * every caller, and both render nothing.
 *
 * **Every site is absent while the shop's field guide is off** (the Features
 * page), so each reader of this — the public trip and site pages' briefings,
 * the recap and the manifest's species shortlist — shows none. The rows stay.
 */
export async function listSiteFieldGuides(db: AppDb, shopId: string, siteIds: string[]) {
  const unique = [...new Set(siteIds)];
  const bySite = new Map<string, (typeof diveSiteCreatures.$inferSelect)[]>();
  if (unique.length === 0) return bySite;
  // The switch rides in the same statement as the rows: a join on the shop
  // with its field guide on, not a read of the shop before it — this sits on
  // the public trip page's one wave, where a second round trip is a phase.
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

/**
 * The field guide for several sites at once, grouped by site: what the public
 * briefing reads for every dive on a day, in one query rather than one per
 * dive, on the page a diver hits straight from a marketing link.
 */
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
 * The DiveDay-published site catalog a shop imports from, one page at a time.
 *
 * This is a catalog we intend to keep adding to — the whole point of it is that
 * a shop anywhere can find its own reef in it — so the surface has to page from
 * the start rather than the day someone notices it renders a thousand cards
 * (AGENTS.md: bound the page, not the capture; ADR
 * 20260803-one-pagination-model). Ordered by slug, which is unique, so the sort
 * needs no tiebreak of its own.
 *
 * The count joins the current-version row exactly as the page does: a template
 * whose `currentVersion` has no matching version row is invisible to both, so
 * neither can promise a card the other cannot render.
 */
export async function listGlobalDiveSiteTemplates(
  db: AppDb,
  options: {
    page?: number;
    limit?: number;
    /** The search, chips and map area the catalog narrows by, as the library's do. */
    filter?: DiveSiteListFilter;
    /**
     * The reading shop: the nearest templates first when it has a location,
     * and every measure in its own depth unit (fourth review, item 46), as the
     * import will land it.
     */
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
          // Published briefings are immutable: changing a briefing publishes
          // a new version. Hash only their small identities, not every JSON
          // briefing. The pager already needs this complete-catalog scan, so
          // the map's revision adds no statement or database round trip.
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

/**
 * The library's search and chips, read off a published briefing, so the catalog
 * answers the same words the shop's own sites do. Always a condition, never
 * `undefined`: it also sits inside a `count(*) filter`.
 */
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

/**
 * How many published templates the catalog holds — the number the library's
 * tail door carries ("Browse the DiveDay catalog / 34 published sites", ADR
 * 20260827-the-shops-shelves).
 *
 * It shares `listGlobalDiveSiteTemplates`' current-version join exactly,
 * rather than reading `globalDiveSites` alone: a template whose
 * `currentVersion` has no matching version row is invisible to the catalog, and
 * a door promising 35 sites onto a catalog that can render 34 is the same
 * broken promise a pager makes when its count outruns its rows (ADR
 * 20260803-one-pagination-model). Never a fetched page's `total` either — that
 * would make the door's number depend on which page was last asked for.
 */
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

/**
 * One published template by slug, at its current version — what the catalog's
 * preview reads.
 *
 * By slug rather than id, because the slug is what a preview URL carries: it is
 * stable, human-readable in a shared link, and the same identifier
 * `src/content/dive-site-templates.ts` publishes under. Null for a slug that names
 * nothing, which the caller renders as the catalog rather than a 404 — a stale
 * link to a withdrawn template should land a staffer on the list, not on an
 * error.
 */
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

/**
 * Current published version for the given templates, as a lookup.
 *
 * The library's "a newer version of this site is published" badge needs one
 * number per *imported* site on the page it is rendering, which is a lookup,
 * not a list — so it asks for exactly those ids rather than reading the whole
 * catalog and indexing it client-side. That distinction is what lets the
 * catalog itself page (`listGlobalDiveSiteTemplates`) without the library
 * silently losing badges for anything past page 1.
 *
 * An empty `templateIds` short-circuits: `inArray(col, [])` is a query that can
 * only ever return nothing, and there is no reason to make the database say so.
 */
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
 * The current published revision for one shop-owned site, with a field-level
 * diff against the version that site started from. Historical catalog rows are
 * immutable, so they provide the baseline without adding another snapshot
 * column to the shop's briefing.
 *
 * A missing version row refuses the whole preview rather than merging against
 * a guess: every writer of `sourceTemplateVersion`
 * (`importGlobalDiveSiteTemplate`, `pullDiveSiteTemplateUpdates`,
 * `undoDiveSiteTemplateUpdate`) takes it from a `globalDiveSiteVersions` row it
 * just read, `seedDiveSiteCatalog` inserts every version 1..N up front, and
 * nothing deletes one — so a baseline the shop's version number points at is
 * always there, and a merge preview built without one would be inventing which
 * fields the shop had edited.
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
  // In the shop's unit, as its row was imported (fourth review, item 46).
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
    // **The field guide's own fields pass through `formFieldGuide`'s rule**
    // (review 2026-10-23, item 11): with the guide off, a template pull writes
    // neither its species nor its tips heading, so the guide comes back as the
    // shop left it when the switch does.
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
        // Bumps the editor's generation like any other writer of this prose:
        // a template pull that left the number alone would hand the next save
        // from an editor opened before it the silent revert `rowVersion`
        // exists to refuse (issue #820).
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
        // Bumps the editor's generation like any other writer of this prose:
        // a template pull that left the number alone would hand the next save
        // from an editor opened before it the silent revert `rowVersion`
        // exists to refuse (issue #820).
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

/**
 * Upcoming departures that dive this site — the reverse lookup from a site to
 * the trips that use it, joined through `trip_dives` (a trip can visit more
 * than one site across its dives, so a trip has no single site).
 */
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
        liveTrip(),
        eq(tripDives.diveSiteId, diveSiteId),
        eq(trips.shopId, shopId),
        ne(trips.status, "cancelled"),
        gte(trips.startsAt, now),
      ),
    )
    .orderBy(asc(trips.startsAt));
  return rows;
}

/**
 * A departure a diver can still buy a seat on, as the public site page lists it.
 *
 * The staff twin above ({@link listUpcomingTripsForSite}) answers "what is on
 * the books here" and is right to include a private charter; this one is read
 * by a stranger, so it wears the same scope the storefront's own schedule
 * does — live, scheduled, **not private**, inside the hour's late-arrival
 * buffer — and counts live bookings so the page can say how much room is left.
 *
 * "Live" is `liveBookingJoin` — the seats somebody is actually holding — and
 * not "every booking but cancelled". A stranger reading this page must be told
 * the same number `createBooking` will honour a second later: with the looser
 * predicate, the moment the desk released a seat (`bookings.status =
 * "no_show"`) this page said **Full** while the trip page and the booking
 * transaction agreed there was room, and the only person who saw the lie was
 * the one who could not sign in to check (`security-reviewer` review,
 * 2026-09-11).
 *
 * The site match is an `exists` over `trip_dives` rather than a join, because a
 * two-tank day on one mooring names the site twice and a join would both
 * duplicate the row and multiply the seat count by two.
 */
export type UpcomingSiteDeparture = {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  /** The seats on sale: the departure's own, capped at its boat's certificate (#2321). */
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
      id: trips.id,
      title: trips.title,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
      capacity: trips.capacity,
      booked: count(bookings.id),
      certifiedPassengers: tripBoatCertifiedPassengers(),
      boatCapacity: tripBoatCapacity(),
      assignedCrewCount: tripAssignedCrewCount(),
    })
    .from(trips)
    .leftJoin(bookings, liveBookingJoin)
    .where(
      and(
        liveTrip(),
        notRehearsal(),
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        eq(trips.isPrivate, false),
        gte(trips.startsAt, new Date(now.getTime() - 60 * 60 * 1000)),
        exists(
          db
            .select({ one: sql`1` })
            .from(tripDives)
            .where(and(eq(tripDives.tripId, trips.id), eq(tripDives.diveSiteId, diveSiteId))),
        ),
      ),
    )
    .groupBy(trips.id)
    .orderBy(asc(trips.startsAt));
  // A diver-only read: `capacity` here is the seats on sale (#2321).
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

/**
 * Every public dive-site page the sitemap may name — the shop's slug and the
 * site's, for a listed, non-demo shop.
 *
 * The same opt-out `listActiveCoursesForSitemap` honours (ADR
 * 20260813-search-listing-is-a-choice): a shop that asked not to be listed
 * keeps its pages — a shared link still works — but they leave the sitemap.
 *
 * There is no "published" flag to filter on and none is invented here: a row
 * in a shop's library is a real place that shop takes divers, which is what
 * the page is about. A site nobody has written a word about still carries its
 * name, its depth and the departures going there, which is more than the shop
 * publishes about it anywhere else.
 */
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
  // A site closed on its shop's today has no public page (loop 5, row 5).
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
 * **A depth-unit switch carries the catalog's words with it** (issue #2683).
 * A briefing is converted to the shop's unit once, at import, so a shop that
 * flips its unit afterwards would read "12 m" under a feet header on every site
 * it copied from the catalog.
 *
 * A site follows only when its prose is still exactly what the import wrote:
 * every prose field and every landmark note equals the catalog version it was
 * copied from, read in the unit the shop is leaving. Then the same version is
 * read in the new unit, so the round trip is the catalog's own pair of
 * renderings and never a conversion of a conversion. A site with any local edit
 * is the shop's own words, whose measures it may have typed itself, and is left
 * as it is, whole; so is a hand-written site, or one whose source version is
 * gone, when it names a measure. Their names come back so staff know which to
 * check by hand.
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
          // (issue #820).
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
  // Every measure in the shop's own unit (fourth review, item 46): the copy is
  // the shop's words from here on, and a feet shop's words say feet.
  const briefing = briefingInUnit(row.version.briefing, await shopDepthUnit(db, shopId));
  // `creatureSlugs` names catalog rows rather than repeating their words, so it
  // is not a site column — it is resolved here into the shop's own field-guide
  // rows, which the shop then edits like anything else it typed.
  const { creatureSlugs, difficultyLevel, ...columns } = briefing;
  // Resolved once: the slug is minted from the *deconflicted* name, so an
  // imported "Molasses Reef 2" is `molasses-reef-2` rather than colliding with
  // the site the shop already holds under that URL.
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
  // A slug the catalog no longer carries is dropped rather than imported as a
  // blank card: an older published version can outlive a species entry, and a
  // shop should get one species fewer, not one nameless tile.
  const creatures = (creatureSlugs ?? []).filter(isMarineLifeSlug);
  if (creatures.length > 0) await replaceDiveSiteCreatures(db, shopId, site.id, creatures);
  return site;
}

/**
 * `name`, or the first free `name 2`, `name 3`, … for this shop.
 *
 * `dive_sites_shop_name_unique` is a hard (shop_id, name) constraint, and an
 * import is the one write that cannot choose its own name — it takes the
 * template's. A shop that already holds a site by that name is the *normal*
 * case, not an edge one: importing a template is exactly how most shops got
 * their copy, and the catalog offers the same card again afterwards (the seeded
 * demo shop ships in precisely that state). Without this the insert raised an
 * unhandled 23505 and the import crashed the page into its error boundary —
 * found the moment e2e/dive-sites.spec.ts first pressed the button.
 *
 * Disambiguating rather than refusing keeps the promise the catalog page makes:
 * importing makes an *independent* briefing and never overwrites the shop's own
 * edits. Same shape as the "Copy and tailor" action's `{name} copy 2` loop.
 * Archived sites count — the unique index does not exclude them.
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
