import type { PGlite } from "@electric-sql/pglite";
import { and, asc, desc, eq, gt, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import { readAfterTheDive } from "@/app/(token)/ready/[token]/_components/after-dive-reads";
import { readReadyActions } from "@/app/(token)/ready/[token]/_components/ready-date-actions";
import { readReadyThread } from "@/app/(token)/ready/[token]/_components/thread-reads";
import { readSchedulePage } from "@/app/s/[shopSlug]/_components/schedule-reads";
import {
  issueBookingCapability,
  verifyBookingCapability,
} from "@/db/bookings/booking-capabilities";
import type { AppDb } from "@/db/client";
import { bookings, trips } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { createTripSeries, listRunningPublicSeries } from "@/db/trips/trips";
import { liveTrip } from "@/db/trips/trips-live";
import { getRecapPageState } from "@/features/after-the-dive/recap/store";
import { buildAfterStateProps } from "@/features/after-the-dive/recap-after-state";
import { getReadyPageHead } from "@/features/boarding/ready-head";
import { diverTranslator } from "@/i18n/messages";
import { queryTimingLogger, withQueryStats } from "@/lib/platform/observability/query-timing";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { EVERY_WEEKDAY } from "@/lib/trips/recurrence";
import { seededShopContext } from "@/test/db";
import { phaseCountingDb, report } from "@/test/render-phases";

vi.mock("next/server", () => ({ after: vi.fn() }));

/**
 * **What the diver pages whose reads live in `src/app` cost** — the public
 * schedule, `/recap/[token]`, and `/ready` before the dive (where every
 * confirmation lands) and once the boat is home (code review 2026-10-13, items
 * 11 and 29). The same instruments as the staff renders and the public
 * booking page (`src/app/shop/[shopSlug]/staff-render-cost.test.ts`, whose header says what a
 * ceiling means); here because the replays call the page's own reader
 * (`readSchedulePage`) and the after-state's (`buildAfterStateProps`), which
 * `src/db` may not import.
 *
 * `DIVEDAY_PRINT_QUERY_COUNTS=1 pnpm test src/app/diver-render-cost.test.ts
 * --reporter=dot --silent=false` prints each number.
 */
async function timedSeededShop(options: { history?: boolean } = {}) {
  const { db: plain, shop } = await seededShopContext(options);
  const db = drizzle({
    client: plain.$client as PGlite,
    logger: queryTimingLogger,
  }) as unknown as AppDb;
  return { db, plain, shop };
}

/**
 * `/ready` once the boat is home (ADR 20260827-the-divers-thread, decision 4):
 * a seat on a departure that ended past the recap floor, whose recap is open.
 * The seeded shop's past days carry no roll call, so this is the commonest
 * shape — the four-hour floor decides, and the page renders the afterglow.
 */
async function readinessLinksForSeatsAfterTheDive(plain: AppDb, shopId: string) {
  const seats = await plain
    .select({ bookingId: bookings.id })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.status, "booked"),
        liveTrip(),
        eq(trips.status, "scheduled"),
        lt(trips.endsAt, new Date(nowDate().getTime() - 6 * HOUR_MS)),
      ),
    )
    .orderBy(desc(trips.startsAt), asc(bookings.id))
    .limit(25);
  const tokens: string[] = [];
  for (const { bookingId } of seats) {
    if ((await getRecapPageState(plain, bookingId)).kind !== "recap") continue;
    const issued = await issueBookingCapability(plain, {
      shopId,
      bookingId,
      purpose: "readiness",
    });
    if (issued) tokens.push(issued.token);
  }
  if (tokens.length === 0) throw new Error("the seeded shop has no past seat with an open recap");
  return tokens;
}

/**
 * `/ready` before the dive: a seat on a departure that has not sailed, the
 * page every booking confirmation lands on. The ceiling holds for the dearest
 * of the seeded shop's seats, as after the dive.
 */
async function readinessLinksForSeatsBeforeTheDive(plain: AppDb, shopId: string) {
  const seats = await plain
    .select({ bookingId: bookings.id })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.status, "booked"),
        liveTrip(),
        eq(trips.status, "scheduled"),
        gt(trips.startsAt, new Date(nowDate().getTime() + 2 * HOUR_MS)),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(bookings.id))
    .limit(25);
  const tokens: string[] = [];
  for (const { bookingId } of seats) {
    const issued = await issueBookingCapability(plain, { shopId, bookingId, purpose: "readiness" });
    if (issued) tokens.push(issued.token);
  }
  if (tokens.length === 0) throw new Error("the seeded shop has no seat before the dive");
  return tokens;
}

/**
 * `/ready`'s reads before the dive, as the page awaits them: the capability,
 * whose departure is not home, so no afterglow is asked; `getReadyPageData` with
 * the party claims chained on it, the thread's one wave and the group claim the
 * thread's sections wait for.
 */
async function readyBeforeTheDiveReads(db: AppDb, token: string) {
  const capability = await verifyBookingCapability(db, { token, purpose: "readiness" });
  if (!capability) throw new Error("the readiness link did not verify");
  const { bookingId, shopId, delivered } = capability;
  const { dataPromise, partyClaimsPromise, groupClaimPromise } = readReadyActions(
    db,
    bookingId,
    shopId,
  );
  const data = await dataPromise;
  if (!data) throw new Error("no ready page data");
  await readReadyThread(db, {
    data,
    bookingId,
    partyClaimsPromise,
    paymentMayBeInFlight: false,
    delivered,
  });
  await groupClaimPromise;
}

/** One seat after the dive, for the tests that count phases and not reads. */
async function readinessLinkForSeatAfterTheDive(plain: AppDb, shopId: string) {
  return (await readinessLinksForSeatsAfterTheDive(plain, shopId))[0] as string;
}

/**
 * `/ready`'s reads after the dive, as the page awaits them: the capability,
 * whose departure is home, so the afterglow is asked first: the seat's head row,
 * then one dock read with the recap started beside it and handed the same read,
 * and the after-state's one wave (`buildAfterStateProps`). The thread's loader
 * never runs on this branch.
 */
async function readyAfterTheDiveReads(db: AppDb, token: string) {
  const capability = await verifyBookingCapability(db, { token, purpose: "readiness" });
  if (!capability) throw new Error("the readiness link did not verify");
  const { bookingId, shopId } = capability;
  const head = await getReadyPageHead(db, { shopId, bookingId });
  if (!head) throw new Error("no ready page head");
  const { detail, shop } = head;
  // The page's own after-dive reads: the roll call, with the recap beside it.
  const afterDive = await readAfterTheDive(db, {
    shopId: shop.id,
    tripId: detail.trip.id,
    endsAt: detail.trip.endsAt,
    bookingId,
    identityHeld: head.identityHeld,
  });
  if (!afterDive.afterTheDive) throw new Error("the seat is not after the dive");
  const recapState = await afterDive.recap();
  if (recapState.kind !== "recap")
    throw new Error(`expected an open recap, got ${recapState.kind}`);
  const noop = async () => undefined;
  await buildAfterStateProps({
    db,
    data: recapState.data,
    bookingId,
    locale: "en-US",
    t: diverTranslator("en-US"),
    mintHandoff: true,
    delivered: true,
    params: {},
    actions: {
      submitReview: noop,
      uploadPhoto: noop,
      unsharePhoto: noop,
      startTip: noop,
      submitPulse: noop,
    } as unknown as Parameters<typeof buildAfterStateProps>[0]["actions"],
  });
}

/**
 * **`/recap/[token]`, the recap email's link** (code review 2026-10-13b, item
 * 32): what the page body awaits once the signature verifies, which reads no
 * row. The recap state, then the after-state's wave; a recap link never mints
 * a handoff, so that write is not here. `generateMetadata` asks for the same
 * state through `recapPageStateCached`, which React answers once per request.
 */
async function recapPageReads(db: AppDb, bookingId: string) {
  const state = await getRecapPageState(db, bookingId);
  if (state.kind !== "recap") throw new Error(`expected an open recap, got ${state.kind}`);
  const noop = async () => undefined;
  await buildAfterStateProps({
    db,
    data: state.data,
    bookingId,
    locale: "en-US",
    t: diverTranslator("en-US"),
    mintHandoff: false,
    delivered: false,
    params: {},
    actions: {
      submitReview: noop,
      uploadPhoto: noop,
      unsharePhoto: noop,
      startTip: noop,
      submitPulse: noop,
    } as unknown as Parameters<typeof buildAfterStateProps>[0]["actions"],
  });
}

/**
 * **The public schedule** (`src/app/s/[shopSlug]/page.tsx`), the shop's
 * most-visited page and the one hot page the tripwire did not measure (code
 * review 2026-10-13, item 11). What its body waits for before it flushes: the
 * shop, `readSchedulePage`'s one batch, and — when the diver has reached the
 * board's last month — the runs that keep going past it. The month's
 * sightings, the reviews and "Our year" each stream behind a boundary of their
 * own, so they hold nothing and are not replayed.
 *
 * Three open-ended runs are made public first, so the board's-end read has
 * series to look at: it is the one read on the page whose cost grew with the
 * shop (code review 2026-10-13, item 29).
 */
async function withRunningSeries(plain: AppDb, shopId: string) {
  // Three open-ended daily runs, each materialized over the whole horizon:
  // the board's-end read used to ship every one of their future dates to
  // keep one line per run (code review 2026-10-13b, item 40), and a replay
  // with one date per run could not see it.
  for (const title of ["Dawn reef", "Midday wreck", "Night dive"]) {
    const created = await createTripSeries(plain, {
      shopId,
      title,
      capacity: 12,
      plannedDives: 1,
      frequency: "weekly",
      intervalWeeks: 1,
      weekdays: EVERY_WEEKDAY,
      anchorDate: "2030-09-07",
      endsOn: null,
      timeZone: "America/New_York",
      template: {
        startsAt: new Date("2030-09-07T11:00:00.000Z"),
        endsAt: new Date("2030-09-07T15:00:00.000Z"),
      },
    });
    if (!created || created.trips.length < 100) throw new Error("the run did not fill its horizon");
  }
}

async function publicSchedulePageReads(db: AppDb, shopSlug: string) {
  const shop = await getShopBySlug(db, shopSlug);
  if (!shop) throw new Error("no shop");
  const now = nowDate();
  await readSchedulePage(db, shop, {
    isEmbed: false,
    lens: undefined,
    cursor: { after: undefined, before: undefined },
    now,
    listMonthBounds: null,
    hasSpaceFilter: false,
    tripTypeFilter: undefined,
  });
  const running = await listRunningPublicSeries(db, shop.id, now);
  if (running.length === 0) throw new Error("the board's-end read found no running series");
}

describe("what a diver's page sends", () => {
  it("reads /ready after the dive", async () => {
    // The past days are history, seeded only on request.
    const { db, plain, shop } = await timedSeededShop({ history: true });
    // The reads differ by seat and a seat's id is random, so the ceiling holds for the dearest.
    const tokens = await readinessLinksForSeatsAfterTheDive(plain, shop.id);
    let dearest = 0;
    for (const token of tokens) {
      const { stats } = await withQueryStats(() => readyAfterTheDiveReads(db, token));
      dearest = Math.max(dearest, stats.queries);
    }
    expect(report("ready after the dive", dearest)).toBeLessThanOrEqual(READY_AFTER_CEILING);
  });

  it("reads /ready before the dive", async () => {
    const { db, plain, shop } = await timedSeededShop();
    let dearest = 0;
    for (const token of await readinessLinksForSeatsBeforeTheDive(plain, shop.id)) {
      const { stats } = await withQueryStats(() => readyBeforeTheDiveReads(db, token));
      dearest = Math.max(dearest, stats.queries);
    }
    expect(report("ready before the dive", dearest)).toBeLessThanOrEqual(READY_BEFORE_CEILING);
  });

  it("reads /recap/[token]", async () => {
    const { db, plain, shop } = await timedSeededShop({ history: true });
    const token = await readinessLinkForSeatAfterTheDive(plain, shop.id);
    const capability = await verifyBookingCapability(plain, { token, purpose: "readiness" });
    if (!capability) throw new Error("the readiness link did not verify");
    const { stats } = await withQueryStats(() => recapPageReads(db, capability.bookingId));
    expect(report("recap", stats.queries)).toBeLessThanOrEqual(RECAP_CEILING);
  });

  it("reads the public schedule", async () => {
    const { db, plain, shop } = await timedSeededShop();
    await withRunningSeries(plain, shop.id);
    const { stats } = await withQueryStats(() => publicSchedulePageReads(db, shop.slug));
    expect(report("public schedule", stats.queries)).toBeLessThanOrEqual(PUBLIC_SCHEDULE_CEILING);
  });

  it("keeps schedule query count fixed as listed departures and first sites grow", async () => {
    const { db, shop } = await timedSeededShop({ history: true });
    const view = {
      isEmbed: false,
      lens: undefined,
      cursor: { after: undefined, before: undefined },
      now: nowDate(),
      listMonthBounds: null,
      hasSpaceFilter: false,
      tripTypeFilter: undefined,
    } as const;
    const wide = await withQueryStats(() => readSchedulePage(db, shop, view));
    const first = wide.result.upcoming.find((trip) => trip.diveSite);
    if (!first) throw new Error("the schedule fixture has no planned site");
    const narrow = await withQueryStats(() =>
      readSchedulePage(db, shop, {
        ...view,
        listMonthBounds: {
          monthStart: first.startsAt,
          monthEnd: new Date(first.startsAt.getTime() + 1),
        },
      }),
    );
    const sites = (rows: typeof wide.result.upcoming) =>
      new Set(rows.flatMap((trip) => (trip.diveSite ? [trip.diveSite.id] : [])));
    expect(wide.result.upcoming.length).toBeGreaterThan(narrow.result.upcoming.length);
    expect(sites(wide.result.upcoming).size).toBeGreaterThan(sites(narrow.result.upcoming).size);
    expect(wide.stats.queries).toBe(narrow.stats.queries);
    expect(wide.stats.queries).toBeLessThanOrEqual(PUBLIC_SCHEDULE_CEILING);
  });
});

describe("how many round trips a diver's page waits for, one after another", () => {
  it("reads /ready after the dive in a bounded number of phases", async () => {
    const { plain, shop } = await timedSeededShop({ history: true });
    const { db, phases } = phaseCountingDb(plain.$client as PGlite);
    const token = await readinessLinkForSeatAfterTheDive(plain, shop.id);
    await readyAfterTheDiveReads(db, token);
    expect(report("ready after the dive phases", phases())).toBeLessThanOrEqual(
      READY_AFTER_PHASE_CEILING,
    );
  });

  it("reads /ready before the dive in a bounded number of phases", async () => {
    const { plain, shop } = await timedSeededShop();
    const { db, phases } = phaseCountingDb(plain.$client as PGlite);
    const [token] = await readinessLinksForSeatsBeforeTheDive(plain, shop.id);
    await readyBeforeTheDiveReads(db, token as string);
    expect(report("ready before the dive phases", phases())).toBeLessThanOrEqual(
      READY_BEFORE_PHASE_CEILING,
    );
  });

  it("reads /recap/[token] in a bounded number of phases", async () => {
    const { plain, shop } = await timedSeededShop({ history: true });
    const { db, phases } = phaseCountingDb(plain.$client as PGlite);
    const token = await readinessLinkForSeatAfterTheDive(plain, shop.id);
    const capability = await verifyBookingCapability(plain, { token, purpose: "readiness" });
    if (!capability) throw new Error("the readiness link did not verify");
    await recapPageReads(db, capability.bookingId);
    expect(report("recap phases", phases())).toBeLessThanOrEqual(RECAP_PHASE_CEILING);
  });

  it("reads the public schedule in a bounded number of phases", async () => {
    const { plain, shop } = await timedSeededShop();
    const { db, phases } = phaseCountingDb(plain.$client as PGlite);
    await withRunningSeries(plain, shop.id);
    await publicSchedulePageReads(db, shop.slug);
    expect(report("public schedule phases", phases())).toBeLessThanOrEqual(
      PUBLIC_SCHEDULE_PHASE_CEILING,
    );
  });
});

// After the dive the boat is home, so the page asks the afterglow before the
// thread's loader: the capability, the seat's head row, one dock read that the
// recap is handed rather than reading again, the recap's own row and wave, and
// the after-state's wave with the handoff it mints. The readiness engine,
// payments, gear and the party are never read for a diver whose day is over.
// The number is the dearest of the seeded shop's seats: a seat whose trip has
// requirements, stages or schedule days pays a few more.
const READY_AFTER_CEILING = 48;
// Before the dive: the capability, the page data, the after-dive check and the
// thread's one wave, set at what the dearest seeded seat reads today.
const READY_BEFORE_CEILING = 43;
const READY_BEFORE_PHASE_CEILING = 5;
const READY_AFTER_PHASE_CEILING = 7;
// `/recap/[token]`, replayed from item 32: the recap's 3 and the after-state's
// next-dive read, with no handoff. Before item 32 the same reads were 7 + 2.
// 31 → 32: the sailed demo departures now carry their planned dives (the trip's
// site lives only in `trip_dives`, issue #3237). No new query was added: the
// field-guide `dive_site_creatures` read (src/db/sites/dive-sites.ts, which returns
// before sending when no dive names a site) used to be skipped for them and now
// runs, one statement.
// 32 → 36 (issue #4328): the after-state's one "what's next" row reads the
// catalog, the diver's level cards and their course seats in one wave beside
// the next-dive pick, then the chosen course's next session. No new phase.
// 36 → 37 (this recap's dive chart): one read of the diver's and the crew's computer dives for
// the trip day, in the after-state's one wave. No new phase.
// 37 → 38 (issue #4307): the dives the crew said this diver sat out, one read in the
// after-state's one wave. No new phase.
const RECAP_CEILING = 38;
const RECAP_PHASE_CEILING = 5;
// The shop, `readSchedulePage`'s batch with its chained reads, then the
// board's-end read. 16 → 14 statements and 7 → 5 phases (item 29): the
// running series' templates are one read, not one per series.
// #4377 adds exactly three batched statements from the existing siteSightings reader:
// recorded dives, tapped departures, and species tallies for all listed first sites.
// Site photos and posted conditions reuse the schedule’s already-joined rows.
const PUBLIC_SCHEDULE_CEILING = 17;
const PUBLIC_SCHEDULE_PHASE_CEILING = 5;
