import type { AppDb } from "@/db/client";
import {
  countGlobalDiveSiteTemplates,
  currentGlobalDiveSiteVersions,
} from "@/db/sites/dive-site-templates";
import {
  type DiveSiteListFilter,
  diveSiteLibrarySize,
  groupSiteLibrary,
  listDiveSiteMapRows,
  listDiveSitesPage,
} from "@/db/sites/dive-sites";

/** Everything the shop's own site library draws: one page of sites, the pins and both doors' numbers. */
export async function loadDiveSiteLibrary(
  db: AppDb,
  shopId: string,
  wanted: { filter: DiveSiteListFilter; page: number; withCatalog: boolean },
) {
  const { area: _area, ...mapFilter } = wanted.filter;
  const [sitePage, librarySize, catalogSize, mapRows] = await Promise.all([
    listDiveSitesPage(db, shopId, wanted.filter, { page: wanted.page }),
    // Shop-wide, never page- or search-scoped.
    diveSiteLibrarySize(db, shopId),
    // The catalog door's number, over the whole published catalog — never the
    // `total` of a page nobody has fetched yet (ADR 20260827-the-shops-shelves).
    wanted.withCatalog ? countGlobalDiveSiteTemplates(db) : Promise.resolve(0),
    // The pins answer the search and chips the list does; the map's own area is
    // what it draws, so it never narrows them.
    listDiveSiteMapRows(db, shopId, mapFilter),
  ]);
  // Looked up for exactly the imported sites on this page, not read off the whole published catalog
  // — that catalog pages now, and indexing one page of it would quietly drop the "newer version
  // published" badge for every site sourced from a template past it.
  const currentTemplateVersion = await currentGlobalDiveSiteVersions(
    db,
    sitePage.rows.map((site) => site.sourceTemplateId).filter((id): id is string => Boolean(id)),
  );
  return {
    sitePage,
    groups: groupSiteLibrary(sitePage.rows),
    librarySize,
    catalogSize,
    mapRows,
    currentTemplateVersion,
  };
}
