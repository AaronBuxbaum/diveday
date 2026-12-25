import { and, asc, count, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import { asText, countWhere } from "@/db/platform/sql-values";
import { globalDiveSites, globalDiveSiteVersions } from "@/db/schema";
import { containsPattern } from "@/lib/platform/like-pattern";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { briefingInUnit } from "@/lib/sites/site-prose-units";
import type { DiveSiteListFilter } from "./dive-sites";
import { globalDiveSiteMapFields } from "./global-dive-site-map-fields";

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
          total: countWhere(matching),
          // Versions are immutable, so the map revision hashes identities from the scan the pager already runs.
          mapRevision: sql`md5(coalesce(string_agg(
            ${globalDiveSites.id}::text || ':' || ${globalDiveSites.slug} || ':' ||
            ${globalDiveSites.currentVersion}::text || ':' || ${globalDiveSiteVersions.id}::text,
            ',' order by ${globalDiveSites.id}
          ), ''))`.mapWith(asText),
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
            sql`((${globalDiveSiteVersions.briefing}->>'forecastLatitude')::numeric - ${shopCoordinates.latitude}) * ((${globalDiveSiteVersions.briefing}->>'forecastLatitude')::numeric - ${shopCoordinates.latitude}) + ((${globalDiveSiteVersions.briefing}->>'forecastLongitude')::numeric - ${shopCoordinates.longitude}) * ((${globalDiveSiteVersions.briefing}->>'forecastLongitude')::numeric - ${shopCoordinates.longitude})`,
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
// no-shop-ok: public or platform-wide: listed shops, the sitemap, the catalog, links no shop holds
export async function listGlobalDiveSiteMapRows(
  db: AppDb,
  filter: Omit<DiveSiteListFilter, "area"> = {},
) {
  const briefing = globalDiveSiteVersions.briefing;
  return db
    .select(globalDiveSiteMapFields)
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
// no-shop-ok: public or platform-wide: listed shops, the sitemap, the catalog, links no shop holds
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
// no-shop-ok: public or platform-wide: listed shops, the sitemap, the catalog, links no shop holds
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
