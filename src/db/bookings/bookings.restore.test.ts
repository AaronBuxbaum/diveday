import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { standingArrivalStatus } from "@/db/boarding/arrival-provenance";
import type { AppDb } from "@/db/client";
import { bookings, courses, tripAssignments, tripsWithDeleted } from "@/db/schema";
import {
  changeTripCrew,
  createTrip,
  getTripRoster,
  listStaff,
  reinstateTrip,
  setTripCrew,
  setTripStatus,
} from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate, nowMs } from "@/lib/time/clock";
import { markArrived } from "@/test/arrivals";
import { fileScopedShopContext } from "@/test/db";
import { cancelBooking, createBooking, restoreBooking } from "./bookings";
import { bookVisitor, seededContextFor, visitor } from "./bookings.test-support";

const ctx = fileScopedShopContext();
const seededContext = seededContextFor(ctx);

describe("restoreBooking (undo of a roster removal)", () => {
  it("restores a canceled booking while the seat is still free", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    await cancelBooking(db, shop.id, booked.bookingId);

    expect(await restoreBooking(db, shop.id, booked.bookingId)).toBe("restored");
    const roster = await getTripRoster(db, shop.id, open.id);
    expect(roster.map((r) => r.person.fullName)).toContain("Nora Quinn");
  });

  it("refuses to restore into a boat that has refilled", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    await cancelBooking(db, shop.id, booked.bookingId);

    // Fill every remaining seat while the removal is undone-able.
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const trip = trips.find((t) => t.id === open.id);
    if (!trip) throw new Error("trip missing");
    for (let seat = trip.booked; seat < trip.capacity; seat++) {
      const fill = await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: open.id,
        fullName: `Fill Seat ${seat}`,
        email: `fill-${seat}@example.com`,
      });
      if (!fill.ok) throw new Error("seat fill failed");
    }

    expect(await restoreBooking(db, shop.id, booked.bookingId)).toBe("trip_full");
    const roster = await getTripRoster(db, shop.id, open.id);
    expect(roster.map((r) => r.person.fullName)).not.toContain("Nora Quinn");
  });

  it("never clobbers a booking that isn't canceled", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    await markArrived(db, booked.bookingId);

    expect(await restoreBooking(db, shop.id, booked.bookingId)).toBe("already_active");
    const [row] = await db.select().from(bookings).where(eq(bookings.id, booked.bookingId));
    expect(row?.status).toBe("booked");
    expect(
      await standingArrivalStatus(db, {
        shopId: shop.id,
        tripId: open.id,
        bookingId: booked.bookingId,
      }),
    ).toBe("arrived");
  });

  it("scopes to the shop and reports unknown bookings", async () => {
    const { db, shop } = await seededContext();
    expect(await restoreBooking(db, shop.id, "00000000-0000-4000-8000-000000000000")).toBe(
      "not_found",
    );
  });

  /**
   * Undo is a seat-granting write, so it answers to the course ratio as well as
   * the boat's capacity (DOM-H2). A two-seat intro session (PADI's Instructor
   * Manual DSD open-water figure, HD-6) with a walk-up in the freed seat is one
   * tap from three uncertified first-timers on one instructor — and the trip's
   * own capacity (12) never notices.
   *
   * 180 days out for the same reason as `src/features/training/courses/store.test.ts`: clear of the
   * seeded instructor's calendar, whatever hour the suite runs at.
   */
  const INTRO_SESSION_OFFSET_MS = 180 * 24 * 60 * 60 * 1000;

  async function introSession(db: AppDb, shopId: string) {
    const [course] = await db
      .select()
      .from(courses)
      .where(and(eq(courses.shopId, shopId), eq(courses.title, "Discover Scuba Diving")));
    if (!course) throw new Error("Discover Scuba Diving course missing");
    const staff = await listStaff(db, shopId);
    const instructor = staff.find((entry) => entry.roles.includes("instructor"));
    if (!instructor) throw new Error("seeded instructor missing");
    const trip = await createTrip(db, {
      shopId,
      courseId: course.id,
      title: "Discover Scuba — restore test",
      startsAt: new Date(nowMs() + INTRO_SESSION_OFFSET_MS),
      endsAt: new Date(nowMs() + INTRO_SESSION_OFFSET_MS + 4 * 60 * 60 * 1000),
      // Capacity 12 is well clear of the 2:1 ratio cap, so nothing but the
      // ratio can refuse anything here.
      capacity: 12,
      plannedDives: 2,
    });
    if (!trip) throw new Error("failed to create intro test trip");
    if (!(await setTripCrew(db, shopId, trip.id, [instructor.person.id]))) {
      throw new Error("failed to assign instructor");
    }
    return trip;
  }

  /**
   * DOM-M3. Roles were shop-wide only, so the crew list said who was aboard and
   * never what they were doing there: an instructor rostered as this trip's
   * deck hand still counted as the session's instructor and cleared
   * `course_unstaffed` on his own, and a divemaster rostered as the captain
   * still bought two students' worth of ratio capacity. The one definition is
   * `countInWaterCrew` (src/lib/crew-and-boats/crew-roles.ts); this is it reaching the gate
   * that actually refuses a seat.
   */
  describe("a per-trip role decides who counts toward the ratio", () => {
    async function bookOne(db: AppDb, shopId: string, tripId: string, name: string) {
      return createBooking(db, {
        actor: "staff",
        shopId,
        tripId,
        fullName: name,
        email: `${name.toLowerCase().replace(/\W+/g, "-")}@example.com`,
      });
    }

    it("does not let an instructor rostered as deck crew staff the session", async () => {
      const { db, shop } = await seededContext();
      const trip = await introSession(db, shop.id);
      const staff = await listStaff(db, shop.id);
      const instructor = staff.find((entry) => entry.roles.includes("instructor"));
      if (!instructor) throw new Error("seeded instructor missing");

      const rosterAs = async (tripRole: "instructor" | "divemaster" | "captain" | "crew" | null) =>
        db
          .update(tripAssignments)
          .set({ tripRole })
          .where(
            and(
              eq(tripAssignments.tripId, trip.id),
              eq(tripAssignments.personId, instructor.person.id),
            ),
          );

      await rosterAs("crew");
      await expect(bookOne(db, shop.id, trip.id, "Ratio Role Diver A")).resolves.toMatchObject({
        ok: false,
        reason: "course_unstaffed",
      });

      // Rostered as the instructor: the session is staffed and seats open.
      await rosterAs("instructor");
      await expect(bookOne(db, shop.id, trip.id, "Ratio Role Diver B")).resolves.toMatchObject({
        ok: true,
      });

      // And an unspecified role is the status quo — exactly what every row
      // written before the column existed carries, and it must keep behaving
      // the way it always did.
      await rosterAs(null);
      await expect(bookOne(db, shop.id, trip.id, "Ratio Role Diver C")).resolves.toMatchObject({
        ok: true,
      });
    });

    /**
     * Both crew write paths refuse to leave a course
     * session with no instructor — and "no instructor" is `countInWaterCrew`,
     * the one definition, not a scan of `person_roles`. Before this,
     * `setTripCrew` refused to *unassign* the session's last instructor but
     * happily rostered the same person onto the deck, which says exactly the
     * same thing about the session and left it unstaffed by a different route.
     */
    it("refuses to roster the last instructor off the ratio, as it refuses to remove them", async () => {
      const { db, shop } = await seededContext();
      const trip = await introSession(db, shop.id);
      const staff = await listStaff(db, shop.id);
      const instructor = staff.find((entry) => entry.roles.includes("instructor"));
      if (!instructor) throw new Error("seeded instructor missing");

      for (const tripRole of ["crew", "captain"] as const) {
        expect(
          await setTripCrew(db, shop.id, trip.id, [{ personId: instructor.person.id, tripRole }]),
        ).toBe(false);
        expect(
          await changeTripCrew(db, shop.id, trip.id, {
            personId: instructor.person.id,
            operation: "assign",
            tripRole,
          }),
        ).toBe(false);
      }
      // Refused, not half-applied: the session is still staffed and still sells.
      await expect(bookOne(db, shop.id, trip.id, "Ratio Symmetry Diver")).resolves.toMatchObject({
        ok: true,
      });
      // Rostering someone onto the deck is fine once somebody else is teaching.
      const second = staff.find(
        (entry) => entry.roles.includes("instructor") && entry.person.id !== instructor.person.id,
      );
      if (second) {
        expect(
          await setTripCrew(db, shop.id, trip.id, [
            { personId: second.person.id, tripRole: "instructor" },
            { personId: instructor.person.id, tripRole: "crew" },
          ]),
        ).toBe(true);
      }
    });

    it("stops a divemaster rostered as captain from raising the seat cap", async () => {
      const { db, shop } = await seededContext();
      const [course] = await db
        .select()
        .from(courses)
        .where(and(eq(courses.shopId, shop.id), eq(courses.title, "Open Water Diver")));
      if (!course) throw new Error("Open Water Diver course missing");
      const staff = await listStaff(db, shop.id);
      const instructor = staff.find((entry) => entry.roles.includes("instructor"));
      const divemaster = staff.find(
        (entry) => entry.roles.includes("divemaster") && !entry.roles.includes("instructor"),
      );
      if (!instructor || !divemaster) throw new Error("seeded crew missing");

      // Entry-level ratio: 8 students per instructor, +2 per certified
      // assistant. Capacity 12 so only the ratio can refuse anything.
      const trip = await createTrip(db, {
        shopId: shop.id,
        courseId: course.id,
        title: "Open Water — per-trip role test",
        startsAt: new Date(nowMs() + INTRO_SESSION_OFFSET_MS + 60 * 60 * 1000),
        endsAt: new Date(nowMs() + INTRO_SESSION_OFFSET_MS + 5 * 60 * 60 * 1000),
        capacity: 12,
        plannedDives: 2,
      });
      if (!trip) throw new Error("failed to create course trip");
      expect(
        await setTripCrew(db, shop.id, trip.id, [
          { personId: instructor.person.id, tripRole: "instructor" },
          { personId: divemaster.person.id, tripRole: "divemaster" },
        ]),
      ).toBe(true);

      // 8 base + 2 for the assistant = 10 seats. Fill 9 of them.
      for (let i = 0; i < 9; i += 1) {
        await expect(bookOne(db, shop.id, trip.id, `OW Ratio Diver ${i}`)).resolves.toMatchObject({
          ok: true,
        });
      }

      // Move the divemaster to the helm. She is still aboard and still a
      // divemaster — she is just not supervising anybody in the water, so the
      // cap drops back to 8 and the boat is already over it.
      expect(
        await changeTripCrew(db, shop.id, trip.id, {
          personId: divemaster.person.id,
          operation: "assign",
          tripRole: "captain",
        }),
      ).toBe(true);
      await expect(bookOne(db, shop.id, trip.id, "OW Ratio Diver 9")).resolves.toMatchObject({
        ok: false,
        reason: "course_ratio_full",
      });

      // Hand her back to the water and the tenth seat exists again.
      expect(
        await changeTripCrew(db, shop.id, trip.id, {
          personId: divemaster.person.id,
          operation: "assign",
          tripRole: "divemaster",
        }),
      ).toBe(true);
      await expect(bookOne(db, shop.id, trip.id, "OW Ratio Diver 10")).resolves.toMatchObject({
        ok: true,
      });
    });
  });

  it("refuses an undo that would put a third diver on a two-seat intro session", async () => {
    const { db, shop } = await seededContext();
    const trip = await introSession(db, shop.id);
    const seated = [];
    for (let i = 0; i < 2; i++) {
      const outcome = await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: `DSD Restore Diver ${i}`,
        email: `dsd-restore-${i}@example.com`,
      });
      if (!outcome.ok) throw new Error("setup booking failed");
      seated.push(outcome.bookingId);
    }
    const removed = seated[0];
    if (!removed) throw new Error("no booking to remove");
    await cancelBooking(db, shop.id, removed);

    // A walk-up takes the freed seat — legitimately, the session is back at 2.
    const walkUp = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "DSD Walk Up",
      email: "dsd-walk-up@example.com",
    });
    expect(walkUp).toMatchObject({ ok: true });

    expect(await restoreBooking(db, shop.id, removed)).toBe("course_ratio_full");
    const roster = await getTripRoster(db, shop.id, trip.id);
    expect(roster).toHaveLength(2);
    expect(roster.map((r) => r.person.fullName)).not.toContain("DSD Restore Diver 0");
  });

  it("still restores onto an intro session while the seat is genuinely free", async () => {
    const { db, shop } = await seededContext();
    const trip = await introSession(db, shop.id);
    const booked = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "DSD Undo Diver",
      email: "dsd-undo@example.com",
    });
    if (!booked.ok) throw new Error("setup booking failed");
    await cancelBooking(db, shop.id, booked.bookingId);

    expect(await restoreBooking(db, shop.id, booked.bookingId)).toBe("restored");
    const roster = await getTripRoster(db, shop.id, trip.id);
    expect(roster.map((r) => r.person.fullName)).toContain("DSD Undo Diver");
  });

  /**
   * Which trip states may refuse an undo, and — more importantly — which must
   * not. An undo is not a new booking: it is a staff member taking back a
   * removal they didn't mean to make, so the trip states that stop a *stranger
   * buying a seat* are mostly none of its business.
   *
   * Exactly one refuses: a **cancelled** departure, which has no roster left to
   * put anyone on. The recovery is real and reachable — reinstate the trip,
   * then undo — and the last case below pins that round trip.
   *
   * A **conditions hold** does not refuse. The glossary defines a hold as
   * "existing bookings remain valid, new bookings pause"; the diver whose row
   * was mis-tapped is an existing booking, and putting them back is undoing a
   * clerical slip, not selling a seat.
   *
   * An **already-departed** trip does not refuse either, and this one is a
   * safety matter rather than a nicety: `cancelBooking` refuses only a diver
   * marked aboard (H-20261015-aboard-diver-removal-at), and Remove still works on every other row at sea
   * (a departed trip is still `scheduled`, and roll call stays live). If
   * the undo refused there, one misclick would strike a diver off an at-sea
   * manifest permanently. The two errors are not symmetric — an under-listed
   * manifest costs a search, an over-listed one costs a tap.
   *
   * The refusal case asserts the booking row is *still cancelled* afterwards,
   * not merely that the outcome reads as a refusal; the two restore cases
   * assert the diver is genuinely back on `getTripRoster`, not merely that the
   * outcome reads as success. Either check on its own would pass for a bug
   * wearing a better return value.
   */
  it("refuses to restore onto a trip the crew has since canceled", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    await cancelBooking(db, shop.id, booked.bookingId);
    await setTripStatus(db, { shopId: shop.id, tripId: open.id, status: "cancelled" });

    expect(await restoreBooking(db, shop.id, booked.bookingId)).toBe("trip_cancelled");
    const [row] = await db.select().from(bookings).where(eq(bookings.id, booked.bookingId));
    expect(row?.status).toBe("cancelled");
    const roster = await getTripRoster(db, shop.id, open.id);
    expect(roster.map((r) => r.person.fullName)).not.toContain(visitor.fullName);
  });

  it("restores onto a trip with a conditions hold in place — an undo is not a new booking", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    await cancelBooking(db, shop.id, booked.bookingId);
    // The hold that stops `createBooking` selling a seat here (see "rejects
    // new bookings while the crew has a conditions hold in place") pauses new
    // bookings; it does not invalidate the ones already made. This diver was
    // already made.
    await db
      .update(tripsWithDeleted)
      .set({ conditionsHold: true })
      .where(eq(tripsWithDeleted.id, open.id));

    expect(await restoreBooking(db, shop.id, booked.bookingId)).toBe("restored");
    const [row] = await db.select().from(bookings).where(eq(bookings.id, booked.bookingId));
    expect(row?.status).toBe("booked");
    const roster = await getTripRoster(db, shop.id, open.id);
    expect(roster.map((r) => r.person.fullName)).toContain(visitor.fullName);
  });

  it("restores onto a boat that has already departed — a mis-removal at sea must be reversible", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    await cancelBooking(db, shop.id, booked.bookingId);
    // Sail the trip rather than move the clock, so this reads the same however
    // the suite's clock is frozen. Removing the wrong roster row happens most
    // easily precisely here — one-handed, on a moving deck, during roll call —
    // and the crew must be able to put the name straight back.
    const departed = new Date(nowDate().getTime() - 2 * 60 * 60 * 1000);
    await db
      .update(tripsWithDeleted)
      .set({ startsAt: departed, endsAt: new Date(departed.getTime() + 60 * 60 * 1000) })
      .where(eq(tripsWithDeleted.id, open.id));

    expect(await restoreBooking(db, shop.id, booked.bookingId)).toBe("restored");
    const [row] = await db.select().from(bookings).where(eq(bookings.id, booked.bookingId));
    expect(row?.status).toBe("booked");
    const roster = await getTripRoster(db, shop.id, open.id);
    expect(roster.map((r) => r.person.fullName)).toContain(visitor.fullName);
  });

  it("takes the undo once the crew reinstates the trip they had canceled", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    await cancelBooking(db, shop.id, booked.bookingId);

    // Stood down, so the undo has nowhere to land...
    await setTripStatus(db, { shopId: shop.id, tripId: open.id, status: "cancelled" });
    expect(await restoreBooking(db, shop.id, booked.bookingId)).toBe("trip_cancelled");
    // ...and back on, so it does. This is the whole reason the refusal is
    // allowed to be a refusal: the notice tells the crew to reinstate the trip
    // first, and that instruction has to actually work.
    await reinstateTrip(db, { shopId: shop.id, tripId: open.id, actorPersonId: null });
    expect(await restoreBooking(db, shop.id, booked.bookingId)).toBe("restored");
    const roster = await getTripRoster(db, shop.id, open.id);
    expect(roster.map((r) => r.person.fullName)).toContain(visitor.fullName);
  });
});
