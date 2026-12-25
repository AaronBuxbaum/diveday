import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { crewAvailabilityBlocks, shops } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import {
  changeTripCrew,
  createTrip,
  crewClashes,
  crewMoveConflicts,
  deleteTrip,
  listStaff,
  moveTrip,
  reinstateTrip,
  setTripCrew,
  setTripStatus,
} from "./trips";
import { FOREIGN_SHOP_ID } from "./trips-crew.test-support";

const ctx = fileScopedShopContext();

/**
 * **What moving a departure would ask of the people on it**.
 *
 * Two facts are load-bearing. **The window, not the day**: a clash is a time
 * overlap, the rule `setTripCrew` and `changeTripCrew` refuse on, so a morning
 * boat plus an afternoon boat (an ordinary double shift) is not one.
 * **The shop's zone**: these run in a shop far from UTC, because every server
 * and CI box here is UTC and a host-zone reading would differ only either side
 * of a shop-local midnight.
 */
describe("crewMoveConflicts", () => {
  /** A shop in Honolulu: UTC-10, no DST, so a shop day runs 10:00Z to 10:00Z. */
  async function honoluluShop(db: AppDb, shopId: string) {
    await db.update(shops).set({ timezone: "Pacific/Honolulu" }).where(eq(shops.id, shopId));
    return "Pacific/Honolulu";
  }

  async function boat(
    db: AppDb,
    shopId: string,
    title: string,
    startsAt: string,
    endsAt: string,
    crew: string[],
  ) {
    const trip = await createTrip(db, {
      shopId,
      title,
      startsAt: new Date(startsAt),
      endsAt: new Date(endsAt),
      capacity: 6,
    });
    if (!trip) throw new Error(`${title} not created`);
    if (crew.length > 0) await setTripCrew(db, shopId, trip.id, crew);
    return trip;
  }

  /** The moving departure: shop-local 2030-08-01, 08:00–12:00. */
  async function movingBoat(db: AppDb, shopId: string, crew: string[]) {
    return boat(
      db,
      shopId,
      "The one being moved",
      "2030-08-01T18:00:00Z",
      "2030-08-01T22:00:00Z",
      crew,
    );
  }

  it("names the crew member whose hours the move would collide with, and the boat", async () => {
    const { db, shop } = ctx;
    const timeZone = await honoluluShop(db, shop.id);
    const [first, second] = await listStaff(db, shop.id);
    if (!first || !second) throw new Error("expected two seeded staff");

    const moving = await movingBoat(db, shop.id, [first.person.id, second.person.id]);
    // Shop-local 2030-08-05 08:00–12:00 — the same hours the move proposes.
    const other = await boat(
      db,
      shop.id,
      "Thursday's other boat",
      "2030-08-05T18:00:00Z",
      "2030-08-05T22:00:00Z",
      [first.person.id],
    );

    const { clashes } = await crewMoveConflicts(
      db,
      shop.id,
      moving.id,
      new Date("2030-08-05T18:00:00Z"),
      timeZone,
    );
    expect(clashes).toEqual([
      {
        personId: first.person.id,
        fullName: first.person.fullName,
        otherTitle: "Thursday's other boat",
        otherTripId: other.id,
      },
    ]);
  });

  /**
   * The two other boats do not overlap *each other* (07:00-09:00, 10:00-12:00),
   * which is how the roster let one person onto both; both overlap the
   * 08:00-12:00 the move proposes. Deduping on the person alone dropped the
   * second boat.
   */
  it("names both boats when the move collides one person with two departures", async () => {
    const { db, shop } = ctx;
    const timeZone = await honoluluShop(db, shop.id);
    const [first] = await listStaff(db, shop.id);
    if (!first) throw new Error("expected a seeded staff member");

    const moving = await movingBoat(db, shop.id, [first.person.id]);
    const early = await boat(
      db,
      shop.id,
      "The 07:00 shore dive",
      "2030-08-05T17:00:00Z",
      "2030-08-05T19:00:00Z",
      [first.person.id],
    );
    const late = await boat(
      db,
      shop.id,
      "The 10:00 reef drift",
      "2030-08-05T20:00:00Z",
      "2030-08-05T22:00:00Z",
      [first.person.id],
    );

    const { clashes } = await crewMoveConflicts(
      db,
      shop.id,
      moving.id,
      new Date("2030-08-05T18:00:00Z"),
      timeZone,
    );
    // Earliest other departure first — the query's own order, so the panel
    // reads down the day rather than in whatever order the rows arrived.
    expect(clashes).toEqual([
      {
        personId: first.person.id,
        fullName: first.person.fullName,
        otherTitle: "The 07:00 shore dive",
        otherTripId: early.id,
      },
      {
        personId: first.person.id,
        fullName: first.person.fullName,
        otherTitle: "The 10:00 reef drift",
        otherTripId: late.id,
      },
    ]);
  });

  /** A day is not a conflict; overlapping hours are (the 08:00 and the 14:00 is a normal Saturday). */
  it("leaves the ordinary double shift alone", async () => {
    const { db, shop } = ctx;
    const timeZone = await honoluluShop(db, shop.id);
    const [first] = await listStaff(db, shop.id);
    if (!first) throw new Error("expected a seeded staff member");

    const moving = await movingBoat(db, shop.id, [first.person.id]);
    // Shop-local 2030-08-05 14:00–18:00 — the same day, two hours after the
    // move's boat ties up.
    await boat(
      db,
      shop.id,
      "The afternoon single",
      "2030-08-06T00:00:00Z",
      "2030-08-06T04:00:00Z",
      [first.person.id],
    );

    const conflicts = await crewMoveConflicts(
      db,
      shop.id,
      moving.id,
      new Date("2030-08-05T18:00:00Z"),
      timeZone,
    );
    expect(conflicts.clashes).toEqual([]);
    expect(conflicts.away).toEqual([]);
  });

  it("asks the same question the roster refuses on, so the two cannot disagree", async () => {
    // The proof rather than the claim: whatever this reports a clash for is a
    // crew list `setTripCrew` would refuse to write.
    const { db, shop } = ctx;
    await honoluluShop(db, shop.id);
    const [first] = await listStaff(db, shop.id);
    if (!first) throw new Error("expected a seeded staff member");

    const moving = await movingBoat(db, shop.id, [first.person.id]);
    const other = await boat(
      db,
      shop.id,
      "Thursday's other boat",
      "2030-08-05T18:00:00Z",
      "2030-08-05T22:00:00Z",
      [],
    );
    // Move it for real with `moveTrip`, then ask the roster to put the same
    // person on the boat it landed beside: refused, for the reason the preview
    // reports. A looser preview rule would warn about states the roster writes.
    const landing = new Date("2030-08-05T18:00:00Z");
    expect((await moveTrip(db, shop.id, moving.id, landing)).ok).toBe(true);
    expect(await setTripCrew(db, shop.id, other.id, [first.person.id])).toBe(false);
  });

  /** Every leg is shifted by the same wall-clock delta the mutation applies; day one is the least likely to be the problem. */
  it("checks every day of a multi-day departure, not only the one it starts on", async () => {
    const { db, shop } = ctx;
    const timeZone = await honoluluShop(db, shop.id);
    const [first] = await listStaff(db, shop.id);
    if (!first) throw new Error("expected a seeded staff member");

    const course = await createTrip(db, {
      shopId: shop.id,
      title: "Rescue, over three days",
      startsAt: new Date("2030-08-01T18:00:00Z"),
      endsAt: new Date("2030-08-03T22:00:00Z"),
      capacity: 6,
      scheduleDays: [
        {
          dayNumber: 1,
          startsAt: new Date("2030-08-01T18:00:00Z"),
          endsAt: new Date("2030-08-01T22:00:00Z"),
        },
        {
          dayNumber: 2,
          startsAt: new Date("2030-08-02T18:00:00Z"),
          endsAt: new Date("2030-08-02T22:00:00Z"),
        },
        {
          dayNumber: 3,
          startsAt: new Date("2030-08-03T18:00:00Z"),
          endsAt: new Date("2030-08-03T22:00:00Z"),
        },
      ],
    });
    if (!course) throw new Error("course not created");
    await setTripCrew(db, shop.id, course.id, [first.person.id]);
    // A boat on what would be the course's **third** day after a four-day move.
    await boat(
      db,
      shop.id,
      "The boat on day three",
      "2030-08-07T18:00:00Z",
      "2030-08-07T22:00:00Z",
      [first.person.id],
    );

    const { clashes } = await crewMoveConflicts(
      db,
      shop.id,
      course.id,
      new Date("2030-08-05T18:00:00Z"),
      timeZone,
    );
    expect(clashes.map((row) => row.otherTitle)).toEqual(["The boat on day three"]);
  });

  it("reads the hours in the shop's zone, not the host's", async () => {
    // 2030-08-06T06:00Z is 2030-08-05, 20:00 in Honolulu. A reader working in
    // UTC would place the moving boat on the 6th and find no overlap at all —
    // green on every UTC box, wrong for the shop.
    const { db, shop } = ctx;
    const timeZone = await honoluluShop(db, shop.id);
    const [first] = await listStaff(db, shop.id);
    if (!first) throw new Error("expected a seeded staff member");

    const moving = await movingBoat(db, shop.id, [first.person.id]);
    await boat(db, shop.id, "The evening boat", "2030-08-06T06:00:00Z", "2030-08-06T09:00:00Z", [
      first.person.id,
    ]);

    const { clashes } = await crewMoveConflicts(
      db,
      shop.id,
      moving.id,
      // Shop-local 2030-08-05, 20:00 — straight into the evening boat.
      new Date("2030-08-06T06:00:00Z"),
      timeZone,
    );
    expect(clashes.map((row) => row.otherTitle)).toEqual(["The evening boat"]);
  });

  /** A blackout informs and never gates, so no clash is found; the preview must still say so. */
  it("says who has told the shop they are away on the days it would move to", async () => {
    const { db, shop } = ctx;
    const timeZone = await honoluluShop(db, shop.id);
    const [first, second] = await listStaff(db, shop.id);
    if (!first || !second) throw new Error("expected two seeded staff");

    const moving = await movingBoat(db, shop.id, [first.person.id, second.person.id]);
    await db.insert(crewAvailabilityBlocks).values({
      shopId: shop.id,
      personId: second.person.id,
      createdByPersonId: second.person.id,
      startsOn: "2030-08-04",
      endsOn: "2030-08-06",
    });

    const conflicts = await crewMoveConflicts(
      db,
      shop.id,
      moving.id,
      new Date("2030-08-05T18:00:00Z"),
      timeZone,
    );
    // Nobody is double-booked — this is the case that would otherwise be quiet.
    expect(conflicts.clashes).toEqual([]);
    expect(conflicts.away).toEqual([
      { personId: second.person.id, fullName: second.person.fullName },
    ]);

    // And a week the blackout does not touch says nothing.
    const elsewhere = await crewMoveConflicts(
      db,
      shop.id,
      moving.id,
      new Date("2030-08-12T18:00:00Z"),
      timeZone,
    );
    expect(elsewhere.away).toEqual([]);
  });

  it("never counts the departure against itself", async () => {
    const { db, shop } = ctx;
    const timeZone = await honoluluShop(db, shop.id);
    const [first] = await listStaff(db, shop.id);
    if (!first) throw new Error("expected a seeded staff member");

    const moving = await movingBoat(db, shop.id, [first.person.id]);
    const { clashes } = await crewMoveConflicts(
      db,
      shop.id,
      moving.id,
      new Date("2030-08-01T18:00:00Z"),
      timeZone,
    );
    expect(clashes).toEqual([]);
  });

  it("ignores a departure that has been taken off the board or called off", async () => {
    // Both are boats nobody is standing on. `check:live-trips` refuses a read
    // of `trips` that carries neither the `trips` view nor a written exemption,
    // and a called-off departure holds no crew member's hours either.
    const { db, shop } = ctx;
    const timeZone = await honoluluShop(db, shop.id);
    const [first] = await listStaff(db, shop.id);
    if (!first) throw new Error("expected a seeded staff member");

    const moving = await movingBoat(db, shop.id, [first.person.id]);
    const deleted = await boat(
      db,
      shop.id,
      "Deleted that morning",
      "2030-08-05T18:00:00Z",
      "2030-08-05T22:00:00Z",
      [first.person.id],
    );
    const at = new Date("2030-08-05T18:00:00Z");
    expect((await crewMoveConflicts(db, shop.id, moving.id, at, timeZone)).clashes).toHaveLength(1);

    await deleteTrip(db, shop.id, deleted.id);
    expect((await crewMoveConflicts(db, shop.id, moving.id, at, timeZone)).clashes).toEqual([]);
  });

  it("answers nothing for another shop's departure, or for a time it cannot read", async () => {
    const { db, shop } = ctx;
    const timeZone = await honoluluShop(db, shop.id);
    const [first] = await listStaff(db, shop.id);
    if (!first) throw new Error("expected a seeded staff member");

    const moving = await movingBoat(db, shop.id, [first.person.id]);
    await boat(
      db,
      shop.id,
      "Thursday's other boat",
      "2030-08-05T18:00:00Z",
      "2030-08-05T22:00:00Z",
      [first.person.id],
    );
    const at = new Date("2030-08-05T18:00:00Z");

    // `trip_assignments` carries no shop_id of its own (CR-007), so the trip
    // id alone must never be enough to read one shop's roster from another.
    expect((await crewMoveConflicts(db, FOREIGN_SHOP_ID, moving.id, at, timeZone)).clashes).toEqual(
      [],
    );
    // A half-typed time is not a question. The panel re-reads as its fields
    // change, and they hold nothing until every segment is filled.
    expect(
      (await crewMoveConflicts(db, shop.id, moving.id, new Date("nope"), timeZone)).clashes,
    ).toEqual([]);
  });
});

/**
 * **The clash a departure is standing in**, nothing proposed.
 *
 * Every setup reaches the state as a shop does: `setTripCrew` and
 * `changeTripCrew` refuse to write an overlap, so the doors in are `moveTrip`,
 * the Details form (`updateTripRecord`) and reinstating a called-off departure,
 * all of which move the boat without reading the roster. Same two load-bearing
 * facts as the move preview: the **window**, not the day, and the **shop's**
 * zone, not the host's.
 */
describe("crewClashes", () => {
  /** A shop in Honolulu: UTC-10, no DST, so a shop day runs 10:00Z to 10:00Z. */
  async function honoluluShop(db: AppDb, shopId: string) {
    await db.update(shops).set({ timezone: "Pacific/Honolulu" }).where(eq(shops.id, shopId));
  }

  async function boat(
    db: AppDb,
    shopId: string,
    title: string,
    startsAt: string,
    endsAt: string,
    crew: string[],
  ) {
    const trip = await createTrip(db, {
      shopId,
      title,
      startsAt: new Date(startsAt),
      endsAt: new Date(endsAt),
      capacity: 6,
    });
    if (!trip) throw new Error(`${title} not created`);
    if (crew.length > 0) await setTripCrew(db, shopId, trip.id, crew);
    return trip;
  }

  /**
   * Saturday's 07:00 two-tank slid onto the 09:00 reef drift, which the same
   * divemaster is already on — the ticket's own scenario, and the one shape a
   * shop can actually reach.
   */
  async function shopWithAMovedDeparture() {
    const { db, shop } = ctx;
    await honoluluShop(db, shop.id);
    const [marisol] = await listStaff(db, shop.id);
    if (!marisol) throw new Error("expected a seeded staff member");

    // Shop-local 2030-08-03: the 09:00–13:00 reef drift, and a 07:00 two-tank
    // that ties up half an hour before it sails.
    const host = await boat(
      db,
      shop.id,
      "The 09:00 reef drift",
      "2030-08-03T19:00:00Z",
      "2030-08-03T23:00:00Z",
      [marisol.person.id],
    );
    const mover = await boat(
      db,
      shop.id,
      "The 07:00 two-tank",
      "2030-08-03T17:00:00Z",
      "2030-08-03T18:30:00Z",
      [],
    );
    // Assigned while the windows were still clear of each other — the roster
    // refuses to write the overlap, which is the whole premise.
    expect(await setTripCrew(db, shop.id, mover.id, [marisol.person.id])).toBe(true);
    // 07:00 slides to 09:00, and nothing looks at the crew.
    expect((await moveTrip(db, shop.id, mover.id, new Date("2030-08-03T19:00:00Z"))).ok).toBe(true);
    return { db, shop, marisol, host, mover };
  }

  it("names the crew member on two boats at once, and the other boat", async () => {
    const { db, shop, marisol, host, mover } = await shopWithAMovedDeparture();

    expect(await crewClashes(db, shop.id, mover.id)).toEqual([
      {
        personId: marisol.person.id,
        fullName: marisol.person.fullName,
        otherTripId: host.id,
        otherTitle: "The 09:00 reef drift",
      },
    ]);
    // And from the boat that never moved: the clash belongs to both hulls, and
    // a staffer opening either one is the person who has to fix it.
    expect(await crewClashes(db, shop.id, host.id)).toEqual([
      {
        personId: marisol.person.id,
        fullName: marisol.person.fullName,
        otherTripId: mover.id,
        otherTitle: "The 07:00 two-tank",
      },
    ]);
  });

  /** The assertion most likely to be dropped when a query moves: a double shift is not a clash. */
  it("leaves the ordinary double shift alone", async () => {
    const { db, shop } = ctx;
    await honoluluShop(db, shop.id);
    const [first] = await listStaff(db, shop.id);
    if (!first) throw new Error("expected a seeded staff member");

    const morning = await boat(
      db,
      shop.id,
      "The 08:00 two-tank",
      "2030-08-01T18:00:00Z",
      "2030-08-01T22:00:00Z",
      [first.person.id],
    );
    // Shop-local the same day, 14:00–18:00 — two hours after the morning boat
    // ties up.
    await boat(
      db,
      shop.id,
      "The afternoon single",
      "2030-08-02T00:00:00Z",
      "2030-08-02T04:00:00Z",
      [first.person.id],
    );

    expect(await crewClashes(db, shop.id, morning.id)).toEqual([]);
  });

  /**
   * **Every leg, not only the first.** The overlap is computed per window, so a
   * course whose third morning lands on another boat clashes even though its
   * first two are clear.
   */
  it("finds a clash on a later leg of a multi-day course", async () => {
    const { db, shop } = ctx;
    await honoluluShop(db, shop.id);
    const [first] = await listStaff(db, shop.id);
    if (!first) throw new Error("expected a seeded staff member");

    const course = await createTrip(db, {
      shopId: shop.id,
      title: "Rescue, over three days",
      startsAt: new Date("2030-08-01T18:00:00Z"),
      endsAt: new Date("2030-08-03T22:00:00Z"),
      capacity: 6,
      scheduleDays: [
        {
          dayNumber: 1,
          startsAt: new Date("2030-08-01T18:00:00Z"),
          endsAt: new Date("2030-08-01T22:00:00Z"),
        },
        {
          dayNumber: 2,
          startsAt: new Date("2030-08-02T18:00:00Z"),
          endsAt: new Date("2030-08-02T22:00:00Z"),
        },
        {
          dayNumber: 3,
          startsAt: new Date("2030-08-03T18:00:00Z"),
          endsAt: new Date("2030-08-03T22:00:00Z"),
        },
      ],
    });
    if (!course) throw new Error("course not created");
    expect(await setTripCrew(db, shop.id, course.id, [first.person.id])).toBe(true);

    // A boat on the course's third morning, parked there by a move — the day
    // the course's own `starts_at` says nothing about.
    const dayThree = await boat(
      db,
      shop.id,
      "The boat on day three",
      "2030-08-09T18:00:00Z",
      "2030-08-09T22:00:00Z",
      [first.person.id],
    );
    expect(await crewClashes(db, shop.id, course.id)).toEqual([]);
    expect((await moveTrip(db, shop.id, dayThree.id, new Date("2030-08-03T18:00:00Z"))).ok).toBe(
      true,
    );

    expect((await crewClashes(db, shop.id, course.id)).map((row) => row.otherTitle)).toEqual([
      "The boat on day three",
    ]);
  });

  /**
   * A called-off departure holds nobody's day, on either side of the question:
   * it cannot double-book a crew member, and its own crew are not double-booked
   * by it. A departure taken off the board is the same fact, spelled
   * `deleted_at`.
   */
  it("ignores a departure that has been called off or taken off the board", async () => {
    const { db, shop, host, mover } = await shopWithAMovedDeparture();
    expect(await crewClashes(db, shop.id, mover.id)).toHaveLength(1);

    await setTripStatus(db, { shopId: shop.id, tripId: host.id, status: "cancelled" });
    expect(await crewClashes(db, shop.id, mover.id)).toEqual([]);
    // The cancelled boat's own panel says nothing either — it is not sailing.
    expect(await crewClashes(db, shop.id, host.id)).toEqual([]);
    await reinstateTrip(db, { shopId: shop.id, tripId: host.id, actorPersonId: null });
    expect(await crewClashes(db, shop.id, mover.id)).toHaveLength(1);
    await deleteTrip(db, shop.id, host.id);
    expect(await crewClashes(db, shop.id, mover.id)).toEqual([]);
  });

  /**
   * **Nothing once the boat is home**:
   * a clash on a departure already back is permanent and unfixable, the
   * saturation failure. `hasReturned` supplies the
   * buffered hour (`.claude/rules/domain.md`), asked of **each departure's own**
   * window, so the 07:00 is home an hour after 20:30 while the reef drift it
   * was slid onto is still out.
   */
  it("stops reporting once the departure it is about has come home", async () => {
    const { db, shop, host, mover } = await shopWithAMovedDeparture();
    // The moved 07:00 now runs 09:00–10:30 shop-local (19:00–20:30Z); the reef
    // drift it landed on runs 09:00–13:00 (19:00–23:00Z).
    const moverStillOut = new Date("2030-08-03T21:29:00Z");
    const moverHome = new Date("2030-08-03T21:31:00Z");
    expect(await crewClashes(db, shop.id, mover.id, moverStillOut)).toHaveLength(1);
    expect(await crewClashes(db, shop.id, mover.id, moverHome)).toEqual([]);

    // The drift is still out at that instant and still says so — the bound is
    // per departure, not a blanket "this day is behind us".
    expect(await crewClashes(db, shop.id, host.id, moverHome)).toHaveLength(1);
    expect(await crewClashes(db, shop.id, host.id, new Date("2030-08-03T23:59:00Z"))).toHaveLength(
      1,
    );
    expect(await crewClashes(db, shop.id, host.id, new Date("2030-08-04T00:01:00Z"))).toEqual([]);
  });

  it("says nothing for a departure with nobody on it, or for another shop's", async () => {
    const { db, shop, mover } = await shopWithAMovedDeparture();
    // `trip_assignments` carries no shop_id of its own (CR-007), so the trip id
    // alone must never be enough to read one shop's roster from another.
    expect(await crewClashes(db, FOREIGN_SHOP_ID, mover.id)).toEqual([]);

    const empty = await boat(
      db,
      shop.id,
      "Nobody rostered yet",
      "2030-08-03T19:00:00Z",
      "2030-08-03T23:00:00Z",
      [],
    );
    expect(await crewClashes(db, shop.id, empty.id)).toEqual([]);
  });

  /**
   * The proof rather than the claim: what this reports is a crew list the
   * roster itself would refuse to write. A reader looser than `setTripCrew`
   * would warn about states the roster happily writes; a tighter one would stay
   * quiet about one it refuses.
   */
  it("asks the same question the roster refuses on, so the two cannot disagree", async () => {
    const { db, shop, marisol, host, mover } = await shopWithAMovedDeparture();
    expect((await crewClashes(db, shop.id, mover.id)).map((row) => row.otherTripId)).toEqual([
      host.id,
    ]);
    // Unassign and re-assign on the boat that hosted the clash: the roster
    // refuses, for exactly the overlap the reader reported.
    expect(
      await changeTripCrew(db, shop.id, host.id, {
        personId: marisol.person.id,
        operation: "unassign",
      }),
    ).toBe(true);
    expect(
      await changeTripCrew(db, shop.id, host.id, {
        personId: marisol.person.id,
        operation: "assign",
      }),
    ).toBe(false);
  });
});
