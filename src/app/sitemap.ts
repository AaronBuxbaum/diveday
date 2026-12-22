"use cache";

import type { MetadataRoute } from "next";
import { cacheLife } from "next/cache";
import { getDb } from "@/db/client";
import { listShopsForSitemap } from "@/db/shop-setup/shops";
import { listDiveSitesForSitemap } from "@/db/sites/dive-sites";
import { WATER_AREAS } from "@/features/public-site/water-areas";
import { listActiveCoursesForSitemap } from "@/features/training/courses";
import { languageAlternates } from "@/i18n/address-locale";
import { publicAppUrl } from "@/lib/messages/notifications";
import { FEATURE_PAGE_SLUGS, featurePagePath } from "@/lib/public-site/feature-pages";
import { MIGRATION_GUIDE_SLUGS } from "@/lib/public-site/migration-guides";
import {
  FIND_YOUR_BOOKING_PATH,
  publicConditionsPath,
  publicCoursePath,
  publicDiveSitePath,
  publicPackagesPath,
  publicReviewsPath,
  publicSchedulePath,
  WATER_INDEX_PATH,
  waterAreaPath,
} from "@/lib/public-site/public-routes";

/**
 * The public marketing surface (the pages in docs/product/marketing.md plus
 * one entry per feature page and per live switching guide), plus every shop's
 * public schedule,
 * active course pages and dive-site pages — all of which carry canonicals and
 * JSON-LD (docs ADR
 * 20260729-booking-page-structured-data) and are indexable by design. Demo
 * shops (including the `blue-mantis` e2e/visual fixture) are excluded at the
 * query layer (`listShopsForSitemap`, `listActiveCoursesForSitemap`) — a demo
 * is a test fixture, not a real shop. Tokened and staff pages are
 * deliberately absent throughout. A genuinely new *kind* of route (not one of
 * these two shapes) is still a publishing decision, not a reflex — add it
 * deliberately rather than by copying this pattern blindly.
 *
 * No `lastModified` is set: there is no cheap, honest "last updated" signal
 * for a shop or course readily available without an extra query, and
 * fabricating one would be worse than omitting it.
 *
 * This route has no request-time API (no `headers()`, no session), so it's
 * eligible for `"use cache"` in full — a shop that signs up between deploys
 * would otherwise stay out of the sitemap until the next one ships, so
 * `cacheLife("hours")` puts a ceiling on that staleness instead (matches the
 * previous `revalidate = 3600`, pre-cacheComponents).
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  cacheLife("hours");
  const origin = publicAppUrl() ?? "http://localhost:3000";
  const entries: Array<{ path: string; priority: number }> = [
    { path: "/", priority: 1 },
    { path: "/product", priority: 0.9 },
    // One page per job a shop hires DiveDay for (`src/lib/public-site/feature-pages.ts`):
    // the entry a shop owner searching for "dive shop waiver software" lands
    // on, so they sit just under the pages that sell the whole.
    ...FEATURE_PAGE_SLUGS.map((slug) => ({ path: featurePagePath(slug), priority: 0.8 })),
    { path: "/pricing", priority: 0.9 },
    { path: "/about", priority: 0.6 },
    // The diver's door back to a lost link: what a
    // diver searching "DiveDay booking" should land on.
    { path: FIND_YOUR_BOOKING_PATH, priority: 0.5 },
    // The water today: a page per area a diver opens in the morning.
    { path: WATER_INDEX_PATH, priority: 0.6 },
    ...WATER_AREAS.map((area) => ({ path: waterAreaPath(area.slug), priority: 0.6 })),
    { path: "/switching", priority: 0.7 },
    { path: "/switching/spreadsheet", priority: 0.8 },
    { path: "/switching/alongside", priority: 0.8 },
    ...MIGRATION_GUIDE_SLUGS.map((slug) => ({ path: `/switching/${slug}`, priority: 0.8 })),
  ];
  const ownPageCount = entries.length;

  const db = await getDb();
  const [shopRows, courseRows, siteRows] = await Promise.all([
    listShopsForSitemap(db),
    listActiveCoursesForSitemap(db),
    listDiveSitesForSitemap(db),
  ]);
  for (const shop of shopRows) {
    entries.push({ path: publicSchedulePath(shop.slug), priority: 0.7 });
    // The price list and the review archive, each only with something on it.
    if (shop.packages) entries.push({ path: publicPackagesPath(shop.slug), priority: 0.5 });
    if (shop.reviews) entries.push({ path: publicReviewsPath(shop.slug), priority: 0.4 });
    if (shop.morningReport) entries.push({ path: publicConditionsPath(shop.slug), priority: 0.5 });
  }
  for (const course of courseRows) {
    entries.push({
      path: publicCoursePath(course.shopSlug, course.courseSlug),
      priority: 0.6,
    });
  }
  // The place pages (N-48).
  for (const site of siteRows) {
    entries.push({
      path: publicDiveSitePath(site.shopSlug, site.siteSlug),
      priority: 0.5,
    });
  }

  const absolute = (path: string) => (path === "/" ? origin : `${origin}${path}`);
  const ownPages = entries.slice(0, ownPageCount).flatMap(({ path, priority }) => {
    const byLanguage = Object.entries(languageAlternates(path));
    const languages = Object.fromEntries(byLanguage.map(([tag, at]) => [tag, absolute(at)]));
    return [...new Set(Object.values(languages))].map((url) => ({
      url,
      priority,
      alternates: { languages },
    }));
  });
  return [
    ...ownPages,
    ...entries.slice(ownPageCount).map(({ path, priority }) => ({ url: absolute(path), priority })),
  ];
}
