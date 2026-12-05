// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { trips } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { createTrip } from "@/db/trips/trips";
import { liveTrip } from "@/db/trips/trips-live";
import { queryTimingLogger, withQueryStats } from "@/lib/platform/observability/query-timing";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { seededShopContext } from "@/test/db";
import { phaseCountingDb, report } from "@/test/render-phases";

/**
 * **What the page that sells a seat, and the tap that buys one, send**
 * (diver-public-08). The trip page is measured through its own reader,
 * `readTripPage`, so a read added to the page is a read counted here; the
 * Book tap through `bookSpot` itself, up to the redirect (the confirmation
 * mail goes out after the response, so it is not counted). Ceilings are
 * today's numbers; a rise says why beside the constant.
 *
 * `DIVEDAY_PRINT_QUERY_COUNTS=1 pnpm test <this file> --silent=false` prints each.
 */

const handle = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: vi.fn(async () => handle.db),
}));
vi.mock("@/i18n/request", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/i18n/request")>()),
  requestLocale: vi.fn(async () => "en-US" as const),
  requestFirstHandLocale: vi.fn(async () => "en-US" as const),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`REDIRECT:${path}`);
  }),
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock("@/lib/platform/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/lib/platform/request-ip", () => ({ clientIp: vi.fn(async () => "203.0.113.7") }));
vi.mock("@/lib/platform/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform/rate-limit")>()),
  checkRateLimit: vi.fn(async () => ({ allowed: true, retryAfterMs: 0 })),
}));

const { readTripPage } = await import("./_lib/page-reads");
const { bookSpot } = await import("./actions");

async function timedSeededShop() {
  const { db: plain, shop } = await seededShopContext();
  const db = drizzle({
    client: plain.$client as PGlite,
    logger: queryTimingLogger,
  }) as unknown as AppDb;
  return { db, plain, shop };
}

async function upcomingBookableTrip(plain: AppDb, shopId: string) {
  const [trip] = await plain
    .select({ id: trips.id })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        liveTrip(),
        eq(trips.status, "scheduled"),
        isNull(trips.courseId),
        gt(trips.startsAt, nowDate()),
      ),
    )
    .orderBy(asc(trips.startsAt))
    .limit(1);
  if (!trip) throw new Error("the seeded shop has no upcoming departure");
  return trip.id;
}

/** The trip page's reads, as the page awaits them: the shop, then `readTripPage`'s one wave. */
async function tripPageReads(db: AppDb, shopSlug: string, tripId: string) {
  handle.db = db;
  const shop = await getShopBySlug(db, shopSlug);
  if (!shop) throw new Error("no shop");
  const page = await readTripPage(db, shop, {
    tripId,
    isEmbed: false,
    bookingToken: undefined,
    interestId: undefined,
    handoffToken: null,
    payDue: false,
    session: Promise.resolve(null) as never,
    now: nowDate(),
  });
  if (!page.trip) throw new Error("no trip");
}

/** A party of one booking a free departure, up to the redirect to `/ready`. */
async function bookOne(db: AppDb, shopSlug: string, tripId: string, email: string) {
  handle.db = db;
  const form = new FormData();
  form.set("partySize", "1");
  form.set("fullName-0", "Budget Diver");
  form.set("email-0", email);
  try {
    await bookSpot({ shopSlug, tripId, embed: false }, {}, form);
    throw new Error("the booking did not redirect");
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith("REDIRECT:/ready/")) throw error;
  }
}

async function freeDeparture(plain: AppDb, shopId: string) {
  const now = nowDate();
  const trip = await createTrip(plain, {
    shopId,
    title: "Budget Two-Tank",
    startsAt: new Date(now.getTime() + 72 * HOUR_MS),
    endsAt: new Date(now.getTime() + 76 * HOUR_MS),
    capacity: 12,
    plannedDives: 2,
  });
  if (!trip) throw new Error("trip not created");
  return trip.id;
}

describe("what selling and buying a seat sends", () => {
  it("reads the trip page", async () => {
    const { db, plain, shop } = await timedSeededShop();
    const tripId = await upcomingBookableTrip(plain, shop.id);
    const { stats } = await withQueryStats(() => tripPageReads(db, shop.slug, tripId));
    expect(report("trip page", stats.queries)).toBeLessThanOrEqual(TRIP_PAGE_CEILING);
  });

  it("reads the trip page in a bounded number of phases", async () => {
    const { plain, shop } = await timedSeededShop();
    const tripId = await upcomingBookableTrip(plain, shop.id);
    const { db, phases } = phaseCountingDb(plain.$client as PGlite);
    await tripPageReads(db, shop.slug, tripId);
    expect(report("trip page phases", phases())).toBeLessThanOrEqual(TRIP_PAGE_PHASE_CEILING);
  });

  it("books a seat", async () => {
    const { db, plain, shop } = await timedSeededShop();
    const tripId = await freeDeparture(plain, shop.id);
    const { stats } = await withQueryStats(() =>
      bookOne(db, shop.slug, tripId, "budget.one@example.com"),
    );
    expect(report("book a seat", stats.queries)).toBeLessThanOrEqual(BOOK_CEILING);
  });

  it("books a seat in a bounded number of phases", async () => {
    const { plain, shop } = await timedSeededShop();
    const tripId = await freeDeparture(plain, shop.id);
    const { db, phases } = phaseCountingDb(plain.$client as PGlite);
    await bookOne(db, shop.slug, tripId, "budget.two@example.com");
    expect(report("book a seat phases", phases())).toBeLessThanOrEqual(BOOK_PHASE_CEILING);
  });
});

// Measured 2026-12-04 (diver-public-08) on the seeded shop, for an anonymous
// visitor and a party of one on a free departure. The trip page's own reader
// reads three statements and one phase more than the hand-made replay it
// replaces in `staff-render-cost.test.ts` measured, which had drifted from it.
const TRIP_PAGE_CEILING = 24;
const TRIP_PAGE_PHASE_CEILING = 4;
// The Book tap opens the lead's release before the redirect, so the page she
// lands on can sign it: twenty statements, two of them the light "is one
// owed?" read (`joinWaiverOwed`), the rest the erasure fence and the record's
// own locked open, and one phase.
const BOOK_CEILING = 48;
const BOOK_PHASE_CEILING = 7;
