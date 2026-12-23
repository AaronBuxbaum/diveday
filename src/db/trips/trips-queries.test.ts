import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/db/client";
import { bookings, courses, shops, tripsWithDeleted } from "@/db/schema";
import { createDiveSite } from "@/db/sites/dive-sites";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { tripPrimarySiteId } from "./trip-primary-site";
import {
  countShopTrips,
  createTrip,
  editTrip,
  listShopDayDepartures,
  nextSessionStartByCourse,
  setTripStatus,
  tripDiveSiteSummaries,
  weekBoard,
} from "./trips";
import { upcomingTripsWithCounts } from "./trips-queries.test-support";

/**
 * File-scoped database: one PGlite for the whole file, and a
 * transaction per test that is rolled back afterwards. Every test here reads
 * the seeded schedule or writes rows it then reads back — none commits, opens
 * its own transaction, or races another statement — which is the rule
 * `fileScopedShopContext` documents for when this is safe.
 */
const ctx = fileScopedShopContext();

describe("demo seed + schedule queries (in-memory PGlite)", () => {
  it("returns upcoming trips ordered by start with correct booked counts", async () => {
    const { db, shop } = ctx;

    const upcoming = await upcomingTripsWithCounts(db, shop.id);
    // 42 before `seed/cert-gates.ts` added the four departures whose cert gates
    // each refuse for exactly one reason (the AOW course session, the
    // Advanced-only drift, the Duane deep sailing, and the nitrox charter), and
    // 46 before `seed/counter-blockers.ts` added the one boat that demands
    // everything at once — the counter's five-reason card, and 47 before
    // `seed/minimum-seats.ts` added the long-range run that only sails with
    // six aboard (ADR 20260813-minimum-head-count-departures).
    expect(upcoming).toHaveLength(48);

    const starts = upcoming.map((t) => t.startsAt.getTime());
    expect(starts).toEqual([...starts].sort((a, b) => a - b));

    const bySlugishTitle = Object.fromEntries(upcoming.map((t) => [t.title, t.booked]));
    // Nine divers, plus the snorkeler and the rider `seed/mixed-boat.ts` adds.
    expect(bySlugishTitle["Two-Tank Reef — Molasses & French"]).toBe(11);
    expect(bySlugishTitle["Wreck Trip — Spiegel Grove"]).toBe(10);
    expect(bySlugishTitle["Two-Tank Reef — Christ of the Abyss"]).toBe(0);
    expect(
      upcoming.find((trip) => trip.title === "Discover Scuba — Pool & Reef")?.course?.title,
    ).toBe("Discover Scuba Diving");
    // The seeded Open Water session is what the public course page books into.
    expect(
      upcoming.find((trip) => trip.title === "Open Water Diver — three-day course")?.course?.title,
    ).toBe("Open Water Diver");
  });

  it("frees the spot when a booking is canceled", async () => {
    const { db, shop } = ctx;

    const before = await upcomingTripsWithCounts(db, shop.id);
    const wreck = before.find((t) => t.title === "Wreck Trip — Spiegel Grove");
    if (!wreck) throw new Error("wreck trip missing");
    expect(wreck.booked).toBe(wreck.sellableCapacity); // seeded sold out

    const [first] = await db.select().from(bookings).limit(1);
    if (!first) throw new Error("no bookings seeded");
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, first.id));

    const after = await upcomingTripsWithCounts(db, shop.id);
    const total = (rows: typeof after) => rows.reduce((sum, t) => sum + t.booked, 0);
    expect(total(after)).toBe(total(before) - 1);
  });
});

describe("countShopTrips", () => {
  it("counts only the shop's own departures, from zero, including past and canceled ones", async () => {
    const { db, shop } = ctx;

    // A brand-new shop next door: zero, untouched by the seeded shop's board.
    const [fresh] = await db
      .insert(shops)
      .values({ name: "Fresh Count", slug: "fresh-count", timezone: "America/New_York" })
      .returning();
    if (!fresh) throw new Error("shop not created");
    expect(await countShopTrips(db, fresh.id)).toBe(0);

    const first = await createTrip(db, {
      shopId: fresh.id,
      title: "First ever",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
    });
    if (!first) throw new Error("trip not created");
    expect(await countShopTrips(db, fresh.id)).toBe(1);

    // Cancelled still counts: "has this shop ever scheduled?" is the question
    // the bookable-moment caller asks, and a cancelled trip answers yes.
    await setTripStatus(db, { shopId: fresh.id, tripId: first.id, status: "cancelled" });
    expect(await countShopTrips(db, fresh.id)).toBe(1);

    // The seeded shop's own count never bleeds in.
    expect(await countShopTrips(db, shop.id)).toBeGreaterThan(1);
  });
});

describe("tripDiveSiteSummaries", () => {
  /** Two sites and a departure that visits them however the test says. */
  const twoSiteShop = async () => {
    const { db, shop } = ctx;
    const benwood = await createDiveSite(db, { shopId: shop.id, name: "Test Benwood" });
    const elbow = await createDiveSite(db, { shopId: shop.id, name: "Test Elbow" });
    return { db, shop, benwood, elbow };
  };

  it("names both sites of a two-site day, in dive order", async () => {
    const { db, shop, benwood, elbow } = await twoSiteShop();
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Two-site day",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
      plannedDives: 2,
      dives: [{ diveSiteId: benwood.id }, { diveSiteId: elbow.id }],
    });
    if (!trip) throw new Error("trip not created");

    const summaries = await tripDiveSiteSummaries(db, shop.id, [trip.id]);
    expect(summaries.get(trip.id)).toEqual({
      sites: [
        { id: benwood.id, name: "Test Benwood" },
        { id: elbow.id, name: "Test Elbow" },
      ],
      undecidedDives: 0,
    });
  });

  it("reports the open tank of a two-tank day with one site chosen", async () => {
    const { db, shop, benwood } = await twoSiteShop();
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "One site so far",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
      plannedDives: 2,
      dives: [{ diveSiteId: benwood.id }, {}],
    });
    if (!trip) throw new Error("trip not created");

    expect((await tripDiveSiteSummaries(db, shop.id, [trip.id])).get(trip.id)).toEqual({
      sites: [{ id: benwood.id, name: "Test Benwood" }],
      undecidedDives: 1,
    });
  });

  it("finds the site when only the *second* tank has one, and reports the open first tank", async () => {
    const { db, shop, elbow } = await twoSiteShop();
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Second tank only",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
      plannedDives: 2,
      dives: [{}, { diveSiteId: elbow.id }],
    });
    if (!trip) throw new Error("trip not created");

    expect((await tripDiveSiteSummaries(db, shop.id, [trip.id])).get(trip.id)).toEqual({
      sites: [{ id: elbow.id, name: "Test Elbow" }],
      undecidedDives: 1,
    });
    // The reader never depends on the pointer agreeing with the dives — see
    // "prefers the dives over the pointer when both exist and disagree" below.
  });

  it("counts one site when the same site is dived twice", async () => {
    const { db, shop, benwood } = await twoSiteShop();
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Same site twice",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
      plannedDives: 2,
      dives: [{ diveSiteId: benwood.id }, { diveSiteId: benwood.id }],
    });
    if (!trip) throw new Error("trip not created");

    expect((await tripDiveSiteSummaries(db, shop.id, [trip.id])).get(trip.id)).toEqual({
      sites: [{ id: benwood.id, name: "Test Benwood" }],
      undecidedDives: 0,
    });
  });

  it("returns nothing for another shop's departure, and an empty map for no ids", async () => {
    const { db, shop, benwood } = await twoSiteShop();
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Not yours",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
      plannedDives: 2,
      dives: [{ diveSiteId: benwood.id }, {}],
    });
    if (!trip) throw new Error("trip not created");
    const [neighbour] = await db
      .insert(shops)
      .values({ name: "Next Door", slug: "next-door-sites", timezone: "America/New_York" })
      .returning();
    if (!neighbour) throw new Error("shop not created");

    expect((await tripDiveSiteSummaries(db, neighbour.id, [trip.id])).size).toBe(0);
    expect((await tripDiveSiteSummaries(db, shop.id, [])).size).toBe(0);
  });

  it("summarizes the whole page of departures in one read", async () => {
    const { db, shop, benwood, elbow } = await twoSiteShop();
    const first = await createTrip(db, {
      shopId: shop.id,
      title: "Page trip one",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
      plannedDives: 2,
      dives: [{ diveSiteId: benwood.id }, { diveSiteId: elbow.id }],
    });
    const second = await createTrip(db, {
      shopId: shop.id,
      title: "Page trip two",
      startsAt: new Date("2030-08-16T12:00:00Z"),
      endsAt: new Date("2030-08-16T16:00:00Z"),
      capacity: 4,
      plannedDives: 1,
      dives: [{}],
    });
    if (!first || !second) throw new Error("trip not created");

    const summaries = await tripDiveSiteSummaries(db, shop.id, [first.id, second.id]);
    expect(summaries.get(first.id)?.sites).toHaveLength(2);
    expect(summaries.get(second.id)).toEqual({ sites: [], undecidedDives: 1 });
  });
});

describe("tripDiveSiteSummaries — a departure with no dive rows", () => {
  /**
   * `trip_dives` is the only place a planned site lives, so a departure with no
   * rows says nothing about where it goes: absent from the map, never
   * `{ sites: [], undecidedDives: 0 }`, which a surface would read as "no dives
   * are open".
   */
  it("is absent from the map", async () => {
    const { db, shop } = ctx;
    const [bare] = await db
      .insert(tripsWithDeleted)
      .values({
        shopId: shop.id,
        title: "Row-only trip",
        startsAt: new Date("2030-08-15T12:00:00Z"),
        endsAt: new Date("2030-08-15T16:00:00Z"),
        capacity: 4,
      })
      .returning();
    if (!bare) throw new Error("trip not created");

    expect((await tripDiveSiteSummaries(db, shop.id, [bare.id])).has(bare.id)).toBe(false);
  });
});

/** The site `tripPrimarySiteId` projects for a trip. */
async function primarySiteOf(db: DbExecutor, tripId: string) {
  const [row] = await db
    .select({ siteId: tripPrimarySiteId(tripsWithDeleted) })
    .from(tripsWithDeleted)
    .where(eq(tripsWithDeleted.id, tripId));
  return row?.siteId ?? null;
}

describe("tripPrimarySiteId — the one site the forecast and calendar feed read", () => {
  /**
   * A projection of `trip_dives`, never a second copy. It is the first dive
   * that has a site, so a departure planned second tank first still offers a
   * forecast point, a calendar `LOCATION` and directions. Never a gate:
   * readiness reads every `trip_dives` site.
   */
  it("points at the first dive that has a site, not strictly dive one", async () => {
    const { db, shop } = ctx;
    const elbow = await createDiveSite(db, { shopId: shop.id, name: "Test Second Tank Only" });
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Second tank planned first",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
      plannedDives: 2,
      dives: [{}, { diveSiteId: elbow.id }],
    });
    if (!trip) throw new Error("trip not created");
    expect(await primarySiteOf(db, trip.id)).toBe(elbow.id);
  });

  it("still prefers dive one when dive one has a site", async () => {
    const { db, shop } = ctx;
    const first = await createDiveSite(db, { shopId: shop.id, name: "Test Tank One" });
    const second = await createDiveSite(db, { shopId: shop.id, name: "Test Tank Two" });
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Both tanks sited",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
      plannedDives: 2,
      dives: [{ diveSiteId: first.id }, { diveSiteId: second.id }],
    });
    if (!trip) throw new Error("trip not created");
    expect(await primarySiteOf(db, trip.id)).toBe(first.id);
  });

  it("stays null when no tank has a site at all", async () => {
    const { db, shop } = ctx;
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Nothing chosen",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
      plannedDives: 2,
      dives: [{}, {}],
    });
    if (!trip) throw new Error("trip not created");
    expect(await primarySiteOf(db, trip.id)).toBeNull();
  });

  it("follows an edit that moves the site from tank one to tank two", async () => {
    const { db, shop } = ctx;
    const first = await createDiveSite(db, { shopId: shop.id, name: "Test Edit Tank One" });
    const second = await createDiveSite(db, { shopId: shop.id, name: "Test Edit Tank Two" });
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Plan changes",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
      plannedDives: 2,
      dives: [{ diveSiteId: first.id }, {}],
    });
    if (!trip) throw new Error("trip not created");

    const outcome = await editTrip(db, shop.id, trip.id, {
      title: trip.title,
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      capacity: trip.capacity,
      plannedDives: 2,
      dives: [{ diveSiteId: null }, { diveSiteId: second.id }],
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("update refused");
    expect(await primarySiteOf(db, trip.id)).toBe(second.id);

    // And the surfaces still read the dives, which is the answer that matters.
    expect((await tripDiveSiteSummaries(db, shop.id, [trip.id])).get(trip.id)).toEqual({
      sites: [{ id: second.id, name: "Test Edit Tank Two" }],
      undecidedDives: 1,
    });
  });

  // The details form's save says whether the boat now leaves at a
  // different time, so its action can write the board's "moved" line.
  it("says the start moved only when the departure instant changed", async () => {
    const { db, shop } = ctx;
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Time check",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
      plannedDives: 2,
    });
    if (!trip) throw new Error("trip not created");
    const patch = {
      title: "Time check, renamed",
      startsAt: trip.startsAt,
      endsAt: new Date("2030-08-15T17:00:00Z"),
      capacity: trip.capacity,
      plannedDives: 2,
    };

    const sameStart = await editTrip(db, shop.id, trip.id, patch);
    if (!sameStart.ok) throw new Error("update refused");
    expect(sameStart.startMoved).toBe(false);

    const later = await editTrip(db, shop.id, trip.id, {
      ...patch,
      startsAt: new Date("2030-08-15T13:00:00Z"),
    });
    if (!later.ok) throw new Error("update refused");
    expect(later.startMoved).toBe(true);
  });
});

/**
 * The week board's own reader (ADR 20260827-clearwater-surface-language,
 * decision 5). The frozen unit clock is 2026-07-21T13:30Z — a Tuesday in the
 * demo shop's America/New_York — so "this week" is Mon 2026-07-20 to Sun
 * 2026-07-26, and the seeded three-day Open Water class (day +9 to day +11)
 * sits in the week after it.
 */
describe("the week board", () => {
  const THIS_WEEK = "2026-07-20";
  const COURSE_WEEK = "2026-07-27";
  const TZ = "America/New_York";
  const OPEN_WATER = "Open Water Diver — three-day course";

  it("draws a multi-day course once, as a span, and never as an entry in the days it covers", async () => {
    const { db, shop } = ctx;

    const week = await weekBoard(db, shop.id, COURSE_WEEK, TZ);

    const span = week.spans.find((row) => row.title === OPEN_WATER);
    expect(span).toBeDefined();
    if (!span) throw new Error("the seeded three-day course is missing from the week");
    expect(span.firstDay).toBe("2026-07-30");
    expect(span.lastDay).toBe("2026-08-01");
    // The join that produces a span multiplies its booking rows by its
    // meeting days; a count that forgot to be distinct would report a class
    // of four students as twelve.
    expect(span.booked).toBeLessThanOrEqual(span.capacity);

    // The silence this design depends on: the days a span covers render the
    // bar and nothing else. A course drawn once as a bar and again as three
    // entries is the same fact said four times.
    const everyEntry = Object.values(week.days).flat();
    expect(everyEntry.filter((entry) => entry.tripId === span.tripId)).toHaveLength(0);
    expect(everyEntry.filter((entry) => entry.title === OPEN_WATER)).toHaveLength(0);
  });

  it("gives a span everything the move, copy and remove panels ask a departure", async () => {
    // A bar replaces the entries for the days it owns, so it is also the only
    // door those days have to `moveTrip`/`duplicateTrip`/`deleteTrip`. Without
    // the run's own start and length the panels cannot open on it at all, and
    // the desktop board becomes the one place in the app where a multi-day
    // course cannot be moved.
    const { db, shop } = ctx;

    const span = (await weekBoard(db, shop.id, COURSE_WEEK, TZ)).spans.find(
      (row) => row.title === OPEN_WATER,
    );
    if (!span) throw new Error("the seeded three-day course is missing from the week");
    expect(span.dayCount).toBe(3);
    // The instant the run begins — its first meeting, not the week's Monday.
    expect(calendarDateInTimezone(span.startsAt, TZ)).toBe(span.firstDay);
    // Still ahead, on the frozen clock: a course meeting next week is not
    // something to be offered no actions.
    expect(span.status).toBe("upcoming");
  });

  it("names the site a cell dives, and the hull it is on", async () => {
    // **What a cell says that its neighbours do not.** Every title in a column
    // shares its prefix, and a 150px column clips exactly the half that
    // differs — so the site leads the meta line, and `boatId` is what lets the
    // column be asked whether one hull is in two places at once (the board's
    // whole question, which had no answer at desktop).
    const { db, shop } = ctx;

    const entries = Object.values((await weekBoard(db, shop.id, THIS_WEEK, TZ)).days).flat();
    expect(entries.length).toBeGreaterThan(0);
    // The seeded board dives real sites, so at least one cell can name one.
    expect(entries.some((entry) => entry.diveSiteName !== null)).toBe(true);
    // `boatId` and `diveMode` are read off the trip row rather than joined, so
    // the type is their guarantee; what the column *does* with them — "more
    // departures than boats", one hull in two places — is pinned where the
    // column is drawn (ScheduleBuilder.test.tsx). The seeded demo week assigns
    // no hulls, so asserting a name here would pin the seed, not the reader.
    expect(entries.every((entry) => entry.diveMode === "boat")).toBe(true);
    // The join that carries the site must not multiply a departure: one row
    // per trip, whatever it is joined to.
    const ids = entries.map((entry) => entry.tripId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("carries a bucket for every day of the week, empty ones included", async () => {
    const { db, shop } = ctx;

    // Far enough out that the demo shop has nothing on the board at all —
    // the seven columns still exist, because an empty cell is the information
    // the grid is for.
    const week = await weekBoard(db, shop.id, "2027-06-07", TZ);

    expect(Object.keys(week.days)).toEqual([
      "2027-06-07",
      "2027-06-08",
      "2027-06-09",
      "2027-06-10",
      "2027-06-11",
      "2027-06-12",
      "2027-06-13",
    ]);
    expect(Object.values(week.days).flat()).toHaveLength(0);
    expect(week.spans).toHaveLength(0);
  });

  it("never draws a departure that has been taken off the board", async () => {
    const { db, shop } = ctx;

    const before = Object.values((await weekBoard(db, shop.id, THIS_WEEK, TZ)).days).flat();
    const victim = before[0];
    if (!victim) throw new Error("no departure in the seeded week to delete");

    // Deleting a departure stamps `deleted_at` (ADR 20260820-every-delete-is-soft);
    // the row survives, so every reader that means *the board* has to say so.
    await db
      .update(tripsWithDeleted)
      .set({ deletedAt: nowDate() })
      .where(eq(tripsWithDeleted.id, victim.tripId));

    const after = await weekBoard(db, shop.id, THIS_WEEK, TZ);
    expect(
      Object.values(after.days)
        .flat()
        .map((entry) => entry.tripId),
    ).not.toContain(victim.tripId);
    expect(after.spans.map((span) => span.tripId)).not.toContain(victim.tripId);
  });

  it("calls a departure sailed only once the late-arrival buffer has passed", async () => {
    const { db, shop } = ctx;
    const now = new Date("2026-07-21T13:30:00.000Z");

    const seeded = Object.values((await weekBoard(db, shop.id, THIS_WEEK, TZ, now)).days).flat()[0];
    if (!seeded) throw new Error("no departure in the seeded week to re-time");

    // Back at the dock half an hour ago: inside the standing one-hour buffer
    // every "has it sailed" check in this app carries, so still the day's work.
    await db
      .update(tripsWithDeleted)
      .set({
        startsAt: new Date(now.getTime() - 3 * 60 * 60 * 1000),
        endsAt: new Date(now.getTime() - 30 * 60 * 1000),
      })
      .where(eq(tripsWithDeleted.id, seeded.tripId));
    const inside = Object.values((await weekBoard(db, shop.id, THIS_WEEK, TZ, now)).days)
      .flat()
      .find((entry) => entry.tripId === seeded.tripId);
    expect(inside?.status).toBe("upcoming");

    // Two hours ago, and the column it sits in is history.
    await db
      .update(tripsWithDeleted)
      .set({
        startsAt: new Date(now.getTime() - 5 * 60 * 60 * 1000),
        endsAt: new Date(now.getTime() - 2 * 60 * 60 * 1000),
      })
      .where(eq(tripsWithDeleted.id, seeded.tripId));
    const outside = Object.values((await weekBoard(db, shop.id, THIS_WEEK, TZ, now)).days)
      .flat()
      .find((entry) => entry.tripId === seeded.tripId);
    expect(outside?.status).toBe("sailed");
  });
});

/**
 * The paper day's list of boats (N-54).
 *
 * The bug this is written against is the one every monthly or daily export has
 * had at least once: bracketing "today" with a UTC instant. The shop that most
 * needs this page prints it at 5 am, which in Florida is 09:00 UTC — the UTC
 * date is still the same one, but at 8 pm it is already tomorrow's, and a naive
 * window hands a captain the wrong board in one direction or the other.
 */
describe("listShopDayDepartures", () => {
  const ctx2 = fileScopedShopContext();
  const TZ = "America/New_York";

  it("holds the shop's own calendar day, in clock order, and nothing either side of it", async () => {
    const { db, shop } = ctx2;
    // 05:00 in Key Largo on 21 July 2026 — the hour this page exists for, and
    // one where the UTC clock already reads 09:00 on the same date.
    const dawn = new Date("2026-07-21T09:00:00.000Z");

    const early = await createTrip(db, {
      shopId: shop.id,
      title: "Paper day — dawn charter",
      startsAt: new Date("2026-07-21T12:00:00.000Z"), // 08:00 local
      endsAt: new Date("2026-07-21T16:00:00.000Z"),
      capacity: 6,
    });
    const late = await createTrip(db, {
      shopId: shop.id,
      title: "Paper day — night dive",
      startsAt: new Date("2026-07-22T01:00:00.000Z"), // 21:00 local, same day
      endsAt: new Date("2026-07-22T03:00:00.000Z"),
      capacity: 6,
    });
    // 20:00 local on the 20th: the previous shop day, and the one a UTC-day
    // window would wrongly keep.
    const yesterday = await createTrip(db, {
      shopId: shop.id,
      title: "Paper day — yesterday evening",
      startsAt: new Date("2026-07-21T00:00:00.000Z"),
      endsAt: new Date("2026-07-21T02:00:00.000Z"),
      capacity: 6,
    });
    if (!early || !late || !yesterday) throw new Error("trip not created");

    const day = await listShopDayDepartures(db, shop.id, TZ, dawn);
    const ids = day.map((row) => row.id);
    expect(ids).toContain(early.id);
    expect(ids).toContain(late.id);
    expect(ids).not.toContain(yesterday.id);
    // The night dive is 13 hours after the dawn charter, and paper reads down.
    expect(ids.indexOf(early.id)).toBeLessThan(ids.indexOf(late.id));
    const starts = day.map((row) => row.startsAt.getTime());
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it("leaves out a canceled departure, a deleted one, and another shop's", async () => {
    const { db, shop } = ctx2;
    const dawn = new Date("2026-07-21T09:00:00.000Z");

    const sailing = await createTrip(db, {
      shopId: shop.id,
      title: "Paper day — still sailing",
      startsAt: new Date("2026-07-21T12:00:00.000Z"),
      endsAt: new Date("2026-07-21T16:00:00.000Z"),
      capacity: 6,
    });
    const called = await createTrip(db, {
      shopId: shop.id,
      title: "Paper day — called off",
      startsAt: new Date("2026-07-21T13:00:00.000Z"),
      endsAt: new Date("2026-07-21T17:00:00.000Z"),
      capacity: 6,
    });
    const removed = await createTrip(db, {
      shopId: shop.id,
      title: "Paper day — taken off the board",
      startsAt: new Date("2026-07-21T14:00:00.000Z"),
      endsAt: new Date("2026-07-21T18:00:00.000Z"),
      capacity: 6,
    });
    if (!sailing || !called || !removed) throw new Error("trip not created");
    await setTripStatus(db, { shopId: shop.id, tripId: called.id, status: "cancelled" });
    // The soft delete every entity carries (ADR 20260820-every-delete-is-soft);
    // the `trips` view is what keeps it off the sheet.
    await db
      .update(tripsWithDeleted)
      .set({ deletedAt: dawn })
      .where(eq(tripsWithDeleted.id, removed.id));

    const ids = (await listShopDayDepartures(db, shop.id, TZ, dawn)).map((row) => row.id);
    expect(ids).toContain(sailing.id);
    expect(ids).not.toContain(called.id);
    expect(ids).not.toContain(removed.id);

    // A different tenant asking for the same instant gets none of it. The
    // packet this feeds carries every diver's emergency contact for the day.
    const otherShopId = "00000000-0000-4000-8000-0000000000ff";
    expect(await listShopDayDepartures(db, otherShopId, TZ, dawn)).toEqual([]);
  });
});

/**
 * **Two honest answers to "when does this course next run", and they differ.**
 *
 * The storefront's shelf may only promise a date a diver can turn up to, so it
 * skips private sessions; the shop's own roster must see them, because a course
 * booked out to one family is scheduled and its staff must not read "Not
 * scheduled" on the morning it runs.
 *
 * The scope had no test at all until this — the public filter was a bare
 * `eq(trips.isPrivate, false)` justified only in prose, so reusing the reader
 * on a staff surface would have quietly under-reported and nothing would have
 * gone red.
 */
describe("nextSessionStartByCourse scope", () => {
  const FAR_FUTURE = new Date("2031-01-01T00:00:00Z");
  const PRIVATE_START = new Date("2031-03-01T14:00:00Z");
  const PUBLIC_START = new Date("2031-03-05T14:00:00Z");

  async function courseWithTwoSessions() {
    const { db, shop } = ctx;
    const [course] = await db
      .select({ id: courses.id })
      .from(courses)
      .where(eq(courses.shopId, shop.id))
      .limit(1);
    if (!course) throw new Error("the seeded shop teaches no courses");

    // The private one is deliberately the EARLIER of the two, so a reader that
    // ignores the scope cannot pass by accident.
    for (const [startsAt, isPrivate] of [
      [PRIVATE_START, true],
      [PUBLIC_START, false],
    ] as const) {
      const trip = await createTrip(db, {
        shopId: shop.id,
        title: isPrivate ? "Private course session" : "Open course session",
        startsAt,
        endsAt: new Date(startsAt.getTime() + 3 * 60 * 60 * 1000),
        capacity: 4,
        plannedDives: 2,
      });
      if (!trip) throw new Error("trip creation failed");
      await db
        .update(tripsWithDeleted)
        .set({ courseId: course.id, isPrivate })
        .where(eq(tripsWithDeleted.id, trip.id));
    }
    return { db, shop, courseId: course.id };
  }

  it("gives the storefront the first session a diver may book", async () => {
    const { db, shop, courseId } = await courseWithTwoSessions();
    const found = await nextSessionStartByCourse(db, shop.id, [courseId], "storefront", FAR_FUTURE);
    expect(found.get(courseId)).toEqual(PUBLIC_START);
  });

  it("gives the shop its own private session, which is earlier", async () => {
    const { db, shop, courseId } = await courseWithTwoSessions();
    const found = await nextSessionStartByCourse(db, shop.id, [courseId], "shop", FAR_FUTURE);
    expect(found.get(courseId)).toEqual(PRIVATE_START);
  });

  /**
   * The state the roster's "Not scheduled" renders, and the one the Schedule
   * act in the row's trailing slot exists to answer. An absent key, not a null.
   */
  it("says nothing about a course with no session ahead of it", async () => {
    const { db, shop, courseId } = await courseWithTwoSessions();
    const afterBoth = new Date("2031-06-01T00:00:00Z");
    for (const scope of ["storefront", "shop"] as const) {
      const found = await nextSessionStartByCourse(db, shop.id, [courseId], scope, afterBoth);
      expect(found.has(courseId)).toBe(false);
    }
  });

  it("is empty for no courses at all, without reaching the database", async () => {
    const { db, shop } = ctx;
    expect(await nextSessionStartByCourse(db, shop.id, [], "shop")).toEqual(new Map());
  });
  /** Takes the session's one seat with a copy of a seeded booking. */
  async function takeTheOnlySeat(tripId: string) {
    const { db, shop } = ctx;
    await db.update(tripsWithDeleted).set({ capacity: 1 }).where(eq(tripsWithDeleted.id, tripId));
    const [seat] = await db.select().from(bookings).where(eq(bookings.shopId, shop.id)).limit(1);
    if (!seat) throw new Error("the seeded shop has no bookings");
    const { id: _id, createdAt: _createdAt, partyLeadBookingId: _lead, ...copy } = seat;
    await db.insert(bookings).values({ ...copy, tripId, status: "booked" });
  }

  /**
   * dive-domain review r4-4, F3: the catalog's "Next Fri, Oct 23" named a
   * session a diver could not join. The storefront's answer is the first
   * session that sells a seat: a conditions hold and a full session are
   * skipped for the next one, and with none left the catalog asks for a date.
   * The shop's own answer still counts them: they are on its books.
   */
  it("gives the storefront the first public session with a seat to sell", async () => {
    const { db, shop, courseId } = await courseWithTwoSessions();
    const held = new Date("2031-02-10T14:00:00Z");
    const full = new Date("2031-02-20T14:00:00Z");
    for (const startsAt of [held, full]) {
      const trip = await createTrip(db, {
        shopId: shop.id,
        title: "Open course session",
        startsAt,
        endsAt: new Date(startsAt.getTime() + 3 * 60 * 60 * 1000),
        capacity: 4,
        plannedDives: 2,
      });
      if (!trip) throw new Error("trip creation failed");
      await db
        .update(tripsWithDeleted)
        .set({ courseId, conditionsHold: startsAt === held })
        .where(eq(tripsWithDeleted.id, trip.id));
      if (startsAt === full) await takeTheOnlySeat(trip.id);
    }
    const storefront = await nextSessionStartByCourse(
      db,
      shop.id,
      [courseId],
      "storefront",
      FAR_FUTURE,
    );
    expect(storefront.get(courseId)).toEqual(PUBLIC_START);
    const own = await nextSessionStartByCourse(db, shop.id, [courseId], "shop", FAR_FUTURE);
    expect(own.get(courseId)).toEqual(held);
  });

  it("gives the storefront no date when every public session ahead is full", async () => {
    const { db, shop, courseId } = await courseWithTwoSessions();
    const [open] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.startsAt, PUBLIC_START));
    if (!open) throw new Error("expected the public session");
    await takeTheOnlySeat(open.id);
    const storefront = await nextSessionStartByCourse(
      db,
      shop.id,
      [courseId],
      "storefront",
      FAR_FUTURE,
    );
    expect(storefront.has(courseId)).toBe(false);
  });
});
