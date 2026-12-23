import type { MigrationGuideSlug } from "@/lib/public-site/migration-guides";
import type { GuideSkeletonLines } from "./guide-skeleton";

/*
 * **How far each switching guide's own words wrap**, for `GuideBodySkeleton`: the lines its title,
 * lede and "you are here" paragraphs take on a phone (390) and a desk (1280), `{ base, sm }`.
 */

/** Keyed by `MigrationGuide.slug`; `guide-skeleton-lines.test.ts` holds every registered guide to an entry. */
export const GUIDE_SKELETON_LINES: Record<MigrationGuideSlug, GuideSkeletonLines> = {
  peek: {
    title: { base: 4, sm: 2 },
    lede: { base: 7, sm: 3 },
    context: [
      { base: 7, sm: 4 },
      { base: 7, sm: 4 },
      { base: 7, sm: 4 },
    ],
  },
  eve: {
    title: { base: 2, sm: 1 },
    lede: { base: 7, sm: 4 },
    context: [
      { base: 8, sm: 4 },
      { base: 10, sm: 5 },
      { base: 4, sm: 2 },
    ],
  },
  // Estimated (no capture): lede 291 characters; paragraphs 296, 207, 139.
  diveshop360: {
    title: { base: 2, sm: 1 },
    lede: { base: 8, sm: 4 },
    context: [
      { base: 8, sm: 4 },
      { base: 6, sm: 3 },
      { base: 4, sm: 2 },
    ],
  },
  // Estimated (no capture): lede 268 characters; paragraphs 308, 264, 446, 151.
  smartwaiver: {
    title: { base: 2, sm: 1 },
    lede: { base: 7, sm: 4 },
    context: [
      { base: 8, sm: 4 },
      { base: 7, sm: 4 },
      { base: 11, sm: 6 },
      { base: 4, sm: 2 },
    ],
  },
  fareharbor: {
    title: { base: 3, sm: 2 },
    lede: { base: 9, sm: 5 },
    context: [
      { base: 9, sm: 5 },
      { base: 7, sm: 4 },
      { base: 8, sm: 4 },
    ],
  },
  rezdy: {
    title: 2,
    lede: { base: 10, sm: 5 },
    context: [
      { base: 10, sm: 5 },
      { base: 7, sm: 4 },
      { base: 7, sm: 4 },
    ],
  },
};

/**
 * The spreadsheet guide: its own hero, two paragraphs, then the four wedge
 * items, one column on a phone and two from `sm`.
 */
export const SPREADSHEET_SKELETON_LINES: GuideSkeletonLines = {
  title: { base: 2, sm: 1 },
  lede: { base: 4, sm: 2 },
  context: [{ base: 4, sm: 2 }, 1],
  list: [
    { title: { base: 2, sm: 1 }, detail: 3 },
    { title: 1, detail: { base: 3, sm: 2 } },
    { title: 1, detail: 3 },
    { title: 1, detail: { base: 4, sm: 3 } },
  ],
};

/** `/switching/alongside`: two intro paragraphs and six tool entries. */
export const ALONGSIDE_SKELETON_LINES: GuideSkeletonLines = {
  title: { base: 3, sm: 2 },
  lede: { base: 6, sm: 3 },
  context: [
    { base: 8, sm: 4 },
    { base: 4, sm: 2 },
  ],
  list: [
    { title: { base: 2, sm: 1 }, detail: { base: 5, sm: 3 } },
    { title: { base: 2, sm: 1 }, detail: { base: 4, sm: 3 } },
    { title: { base: 2, sm: 1 }, detail: { base: 4, sm: 3 } },
    { title: 1, detail: { base: 3, sm: 2 } },
    { title: 1, detail: { base: 4, sm: 3 } },
    { title: 1, detail: { base: 3, sm: 2 } },
  ],
};
