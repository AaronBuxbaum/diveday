import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { tripsWithDeleted } from "@/db/schema";
import { createTripLens } from "@/features/trips/trip-lenses";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  createTrip,
  offsetUpcomingTripsWithCounts,
  pagedUpcomingTripsWithCounts,
  SCHEDULE_PAGE_SIZE,
  upcomingScheduleRange,
  upcomingScheduleStats,
} from "./trips";
import { upcomingTripsWithCounts } from "./trips-queries.test-support";

const ctx = fileScopedShopContext();

describe("paged schedule queries", () => {
  it("pages the board with a keyset cursor, in departure order, without gaps", async () => {
    const { db, shop } = ctx;
    const all = await upcomingTripsWithCounts(db, shop.id);

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let hops = 0; hops < 20; hops++) {
      const page = await pagedUpcomingTripsWithCounts(db, shop.id, { cursor, limit: 5 });
      expect(page.trips.length).toBeLessThanOrEqual(5);
      seen.push(...page.trips.map((t) => t.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(all.map((t) => t.id));

    // The extended roster is well past SCHEDULE_PAGE_SIZE, so the default
    // page truncates to the first page's worth, in departure order.
    const onePage = await pagedUpcomingTripsWithCounts(db, shop.id);
    expect(onePage.nextCursor).not.toBeNull();
    expect(onePage.trips.map((t) => t.id)).toEqual(
      all.slice(0, SCHEDULE_PAGE_SIZE).map((t) => t.id),
    );
  });

  /**
   * Four boats leaving at the same minute. The board orders them
   * by title, then id, so its keyset cursor has to carry the title too, or a
   * page boundary between two of them skips or repeats one. The titles are
   * dealt against id order, so a pass means the title key decides rather than
   * the ids happening to agree with it; and every page size from 1 to 5 puts
   * a boundary at each position among the four.
   */
  it("pages same-minute departures by title, never skipping or repeating one at a page boundary", async () => {
    const { db, shop } = ctx;
    const startsAt = new Date(nowDate().getTime() + 400 * 24 * 60 * 60 * 1000);
    const endsAt = new Date(startsAt.getTime() + 4 * 60 * 60 * 1000);
    const created: string[] = [];
    for (let n = 0; n < 4; n++) {
      const trip = await createTrip(db, {
        shopId: shop.id,
        title: `Same minute ${n}`,
        startsAt,
        endsAt,
        capacity: 10,
        plannedDives: 2,
      });
      if (!trip) throw new Error("failed to create same-minute fixture");
      created.push(trip.id);
    }
    const byId = [...created].sort();
    const titles = ["Delta drift", "Charlie wall", "Bravo reef", "Alpha wreck"];
    for (const [index, id] of byId.entries()) {
      await db
        .update(tripsWithDeleted)
        .set({ title: titles[index] })
        .where(eq(tripsWithDeleted.id, id));
    }
    const expected = [...byId].reverse();

    const all = await upcomingTripsWithCounts(db, shop.id);
    for (let limit = 1; limit <= 5; limit++) {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let hops = 0; hops < 200; hops++) {
        const page = await pagedUpcomingTripsWithCounts(db, shop.id, { cursor, limit });
        seen.push(...page.trips.map((t) => t.id));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.filter((id) => created.includes(id))).toEqual(expected);
      expect(seen).toEqual(all.map((t) => t.id));
    }
  });

  it("treats a hand-crafted cursor carrying a non-uuid id as page one", async () => {
    const { db, shop } = ctx;
    // `?after=` on the **public** schedule (`/s/[shopSlug]`) is a URL string
    // from an anonymous visitor, and its id half lands in `gt(trips.id, …)`
    // against a `uuid` column. A cursor of the right shape carrying junk used
    // to reach Postgres as a literal it cannot parse — `invalid input syntax
    // for type uuid`, a 500 with no session in front of it
    // (FU-20260814-orders-stray-person-id-500's sweep). `decodeCursor` already
    // says anything unparsable is page one; this is that.
    const forged = Buffer.from(
      JSON.stringify(["2026-07-24T00:00:00.000Z", "Wreck Trek", "nope"]),
      "utf8",
    ).toString("base64url");
    const forgedPage = await pagedUpcomingTripsWithCounts(db, shop.id, { cursor: forged });
    const firstPage = await pagedUpcomingTripsWithCounts(db, shop.id);
    expect(forgedPage.trips.map((t) => t.id)).toEqual(firstPage.trips.map((t) => t.id));
  });

  it("filters to fun dives or course sessions on request", async () => {
    const { db, shop } = ctx;
    const all = await upcomingTripsWithCounts(db, shop.id);
    expect(all.some((t) => t.course !== null)).toBe(true);
    expect(all.some((t) => t.course === null)).toBe(true);

    // A large limit — this test verifies filtering correctness across the
    // whole seed, not pagination, so neither call should be page-size-clipped.
    const funDives = await pagedUpcomingTripsWithCounts(db, shop.id, {
      tripType: "fun_dive",
      limit: 1000,
    });
    expect(funDives.trips.length).toBeGreaterThan(0);
    expect(funDives.trips.every((t) => t.course === null)).toBe(true);

    const courseSessions = await pagedUpcomingTripsWithCounts(db, shop.id, {
      tripType: "course",
      limit: 1000,
    });
    expect(courseSessions.trips.length).toBeGreaterThan(0);
    expect(courseSessions.trips.every((t) => t.course !== null)).toBe(true);

    expect(funDives.trips.length + courseSessions.trips.length).toBe(all.length);
  });

  it("filters to trips with an open seat on request", async () => {
    const { db, shop } = ctx;
    const all = await upcomingTripsWithCounts(db, shop.id);
    expect(all.some((t) => t.booked >= t.sellableCapacity)).toBe(true); // the seed has a full trip
    expect(all.some((t) => t.booked < t.sellableCapacity)).toBe(true);

    const withSpace = await pagedUpcomingTripsWithCounts(db, shop.id, {
      hasSpace: true,
      limit: 200,
    });
    expect(withSpace.trips.length).toBeGreaterThan(0);
    expect(withSpace.trips.length).toBeLessThan(all.length);
    expect(withSpace.trips.every((t) => t.booked < t.sellableCapacity)).toBe(true);
  });

  /**
   * **The lens narrows in SQL, inside `upcomingTripScope`** — ADR
   * 20260904-reef-all-the-way-down, decision 2.
   *
   * The board is keyset-paged at fourteen rows. A lens applied over the fetched
   * page would yield short pages, empty pages, and a "Show later" that promises
   * departures it cannot deliver; applied in the scope, the pages stay honest
   * and every other filter still composes with it.
   */
  it("narrows the board to one of the shop's own words, and still pages it", async () => {
    const { db, shop } = ctx;
    const lens = await createTripLens(db, shop.id, "Easygoing reef");
    if (!lens) throw new Error("lens insert failed");
    const all = await upcomingTripsWithCounts(db, shop.id);
    const wearing = all.slice(0, 3).map((trip) => trip.id);
    for (const id of wearing) {
      await db.update(tripsWithDeleted).set({ lensId: lens.id }).where(eq(tripsWithDeleted.id, id));
    }

    const narrowed = await pagedUpcomingTripsWithCounts(db, shop.id, {
      lensId: lens.id,
      limit: 200,
    });
    expect(narrowed.trips.map((trip) => trip.id).sort()).toEqual([...wearing].sort());

    // And the cursor walks the narrowed list rather than the whole board.
    const firstPage = await pagedUpcomingTripsWithCounts(db, shop.id, {
      lensId: lens.id,
      limit: 2,
    });
    expect(firstPage.trips).toHaveLength(2);
    expect(firstPage.nextCursor).not.toBeNull();
    const secondPage = await pagedUpcomingTripsWithCounts(db, shop.id, {
      lensId: lens.id,
      limit: 2,
      cursor: firstPage.nextCursor ?? undefined,
    });
    expect(secondPage.trips).toHaveLength(1);
    expect(secondPage.nextCursor).toBeNull();
  });

  it("composes with the open-seat filter rather than replacing it", async () => {
    const { db, shop } = ctx;
    const lens = await createTripLens(db, shop.id, "Wrecks");
    if (!lens) throw new Error("lens insert failed");
    const all = await upcomingTripsWithCounts(db, shop.id);
    const full = all.find((trip) => trip.booked >= trip.sellableCapacity);
    const roomy = all.find((trip) => trip.booked < trip.sellableCapacity);
    if (!full || !roomy) throw new Error("expected the seed to hold a full and a roomy departure");
    for (const trip of [full, roomy]) {
      await db
        .update(tripsWithDeleted)
        .set({ lensId: lens.id })
        .where(eq(tripsWithDeleted.id, trip.id));
    }

    const both = await pagedUpcomingTripsWithCounts(db, shop.id, { lensId: lens.id, limit: 200 });
    expect(both.trips.map((trip) => trip.id).sort()).toEqual([full.id, roomy.id].sort());

    const withSpace = await pagedUpcomingTripsWithCounts(db, shop.id, {
      lensId: lens.id,
      hasSpace: true,
      limit: 200,
    });
    expect(withSpace.trips.map((trip) => trip.id)).toEqual([roomy.id]);
  });

  it("keeps the one-hour late-arrival buffer under a lens", async () => {
    // AGENTS.md's trips buffer: a departure that left half an hour ago has not
    // "sailed" yet, and a new predicate beside `nowWithBuffer` must not be what
    // takes it off the board.
    const { db, shop } = ctx;
    const lens = await createTripLens(db, shop.id, "After dark");
    if (!lens) throw new Error("lens insert failed");
    const now = nowDate();
    const startsAt = new Date(now.getTime() - 30 * 60 * 1000);
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Late-arrival lens departure",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 3 * 60 * 60 * 1000),
      capacity: 8,
      plannedDives: 2,
    });
    if (!trip) throw new Error("trip creation failed");
    await db
      .update(tripsWithDeleted)
      .set({ lensId: lens.id })
      .where(eq(tripsWithDeleted.id, trip.id));

    const narrowed = await pagedUpcomingTripsWithCounts(db, shop.id, {
      lensId: lens.id,
      now,
      limit: 200,
    });
    expect(narrowed.trips.map((row) => row.id)).toContain(trip.id);
  });

  /**
   * The add-booking picker's reader. The board keeps its cursor stack — it
   * walks a stream forward — but a *pick one departure* step needs to say
   * "page 2 of 4" and go back, so it reads the same list through `offsetPage`
   * (ADR 20260803-one-pagination-model).
   */
  it("offset-pages the same list the board keysets, with an honest count", async () => {
    const { db, shop } = ctx;
    const all = await upcomingTripsWithCounts(db, shop.id);

    const first = await offsetUpcomingTripsWithCounts(db, shop.id, { limit: 5 });
    expect(first.total).toBe(all.length);
    expect(first.pageCount).toBe(Math.ceil(all.length / 5));

    const seen: string[] = [];
    for (let page = 1; page <= first.pageCount; page += 1) {
      const chunk = await offsetUpcomingTripsWithCounts(db, shop.id, { page, limit: 5 });
      expect(chunk.page).toBe(page);
      expect(chunk.total).toBe(all.length);
      seen.push(...chunk.trips.map((trip) => trip.id));
    }
    expect(seen).toEqual(all.map((trip) => trip.id));

    // Back one page is the page you came from — the capability the picker's
    // "go look at the board" link never had.
    const second = await offsetUpcomingTripsWithCounts(db, shop.id, { page: 2, limit: 5 });
    const back = await offsetUpcomingTripsWithCounts(db, shop.id, { page: 1, limit: 5 });
    expect(back.trips.map((trip) => trip.id)).toEqual(first.trips.map((trip) => trip.id));
    expect(second.trips.map((trip) => trip.id)).not.toEqual(back.trips.map((trip) => trip.id));

    for (const requested of [0, -3, Number.NaN]) {
      const clamped = await offsetUpcomingTripsWithCounts(db, shop.id, {
        page: requested,
        limit: 5,
      });
      expect(clamped.page).toBe(1);
      expect(clamped.trips.map((trip) => trip.id)).toEqual(first.trips.map((trip) => trip.id));
    }

    const past = await offsetUpcomingTripsWithCounts(db, shop.id, { page: 999, limit: 5 });
    expect(past.page).toBe(past.pageCount);
    expect(past.trips.length).toBeGreaterThan(0);
  });

  /**
   * The picker filters to departures with a seat left, so its count has to be
   * taken over the same `having`-filtered set. Counting `trips` directly would
   * page a sold-out Saturday into "page 3 of 5" and then render nothing there.
   */
  it("counts only the departures its filters actually list", async () => {
    const { db, shop } = ctx;
    const all = await upcomingTripsWithCounts(db, shop.id);
    const withSpaceCount = all.filter((trip) => trip.booked < trip.sellableCapacity).length;
    expect(withSpaceCount).toBeLessThan(all.length); // the seed has a full trip

    const spaced = await offsetUpcomingTripsWithCounts(db, shop.id, { hasSpace: true, limit: 5 });
    expect(spaced.total).toBe(withSpaceCount);
    expect(spaced.pageCount).toBe(Math.ceil(withSpaceCount / 5));

    const everySpaced: string[] = [];
    for (let page = 1; page <= spaced.pageCount; page += 1) {
      const chunk = await offsetUpcomingTripsWithCounts(db, shop.id, {
        hasSpace: true,
        page,
        limit: 5,
      });
      everySpaced.push(...chunk.trips.map((trip) => trip.id));
    }
    expect(everySpaced).toHaveLength(withSpaceCount);
    expect(new Set(everySpaced).size).toBe(withSpaceCount);

    const courses = await offsetUpcomingTripsWithCounts(db, shop.id, {
      tripType: "course",
      limit: 5,
    });
    expect(courses.total).toBe(all.filter((trip) => trip.course !== null).length);
  });

  it("computes board-wide stats that match the full list", async () => {
    const { db, shop } = ctx;
    const all = await upcomingTripsWithCounts(db, shop.id);
    const stats = await upcomingScheduleStats(db, shop.id);

    expect(stats.departures).toBe(all.length);
    expect(stats.booked).toBe(all.reduce((sum, t) => sum + t.booked, 0));
    expect(stats.openSeats).toBe(
      all.reduce((sum, t) => sum + Math.max(0, t.sellableCapacity - t.booked), 0),
    );
    expect(stats.atCapacity).toBe(all.filter((t) => t.booked >= t.sellableCapacity).length);

    const range = await upcomingScheduleRange(db, shop.id);
    expect(range.first?.getTime()).toBe(all[0]?.startsAt.getTime());
    expect(range.last?.getTime()).toBe(all.at(-1)?.startsAt.getTime());
  });

  it("bounds the page to an explicit month, so the list can follow the calendar", async () => {
    const { db, shop } = ctx;
    const now = new Date("2030-07-01T00:00:00.000Z");

    const august = await createTrip(db, {
      shopId: shop.id,
      title: "August trip",
      startsAt: new Date("2030-08-15T12:00:00Z"),
      endsAt: new Date("2030-08-15T16:00:00Z"),
      capacity: 4,
    });
    const september = await createTrip(db, {
      shopId: shop.id,
      title: "September trip",
      startsAt: new Date("2030-09-15T12:00:00Z"),
      endsAt: new Date("2030-09-15T16:00:00Z"),
      capacity: 4,
    });
    if (!august || !september) throw new Error("trip not created");

    const augustPage = await pagedUpcomingTripsWithCounts(db, shop.id, {
      now,
      monthStart: new Date("2030-08-01T00:00:00Z"),
      monthEnd: new Date("2030-09-01T00:00:00Z"),
    });
    expect(augustPage.trips.map((t) => t.id)).toEqual([august.id]);
    expect(augustPage.nextCursor).toBeNull();

    const septemberPage = await pagedUpcomingTripsWithCounts(db, shop.id, {
      now,
      monthStart: new Date("2030-09-01T00:00:00Z"),
      monthEnd: new Date("2030-10-01T00:00:00Z"),
    });
    expect(septemberPage.trips.map((t) => t.id)).toEqual([september.id]);

    // A month bound that starts before `now` still respects `now` as the floor.
    const augustFromLaterNow = await pagedUpcomingTripsWithCounts(db, shop.id, {
      now: new Date("2030-08-16T00:00:00Z"),
      monthStart: new Date("2030-08-01T00:00:00Z"),
      monthEnd: new Date("2030-09-01T00:00:00Z"),
    });
    expect(augustFromLaterNow.trips).toHaveLength(0);
  });
});
