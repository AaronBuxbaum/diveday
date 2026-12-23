import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { recordRentalFit } from "@/db/gear/rental-fit";
import { bookings, peopleWithRemoved, personRoles, shops, tripsWithDeleted } from "@/db/schema";
import { createTrip, getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { createDiver } from "@/features/people/divers/store";
import { rentalFitSizeText as fitSize } from "@/lib/gear/rental-fit-text";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { cancelBooking, createBooking, createBookingParty, getBookingForTrip } from "./bookings";
import { bookVisitor, seededContextFor, visitor } from "./bookings.test-support";

const ctx = fileScopedShopContext();
const seededContext = seededContextFor(ctx);

describe("createBooking (in-memory PGlite)", () => {
  it("books a new visitor, creating a person with the diver role", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await bookVisitor(db, shop.id, open.id);
    expect(outcome).toMatchObject({ ok: true, personName: "Nora Quinn" });

    const roster = await getTripRoster(db, shop.id, open.id);
    expect(roster.map((r) => r.person.fullName)).toContain("Nora Quinn");

    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.email, visitor.email)),
      );
    if (!person) throw new Error("person not created");
    const roles = await db.select().from(personRoles).where(eq(personRoles.personId, person.id));
    expect(roles.map((r) => r.role)).toContain("diver");
  });

  it("dedupes the person by email across trips", async () => {
    const { db, shop, open } = await seededContext();
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const night = trips.find((t) => t.title.startsWith("Night Dive"));
    if (!night) throw new Error("night trip missing");

    await bookVisitor(db, shop.id, open.id);
    const second = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: night.id,
      fullName: "NORA QUINN",
      email: "Nora@Example.com", // different case, same human
    });
    expect(second.ok).toBe(true);

    const matches = await db
      .select()
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.email, visitor.email)),
      );
    expect(matches).toHaveLength(1);
  });

  it("books a counter walk-in with no email on file, never deduping two of them together", async () => {
    const { db, shop, open } = await seededContext();
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const night = trips.find((t) => t.title.startsWith("Night Dive"));
    if (!night) throw new Error("night trip missing");

    const first = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Walk-in Diver",
    });
    expect(first).toMatchObject({ ok: true, personName: "Walk-in Diver" });

    // A second walk-in booked under the exact same name, still no email — with
    // nothing to dedup against, this must never collapse onto the first
    // person's row (that would attach a stranger's booking to their history).
    const second = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: night.id,
      fullName: "Walk-in Diver",
    });
    expect(second).toMatchObject({ ok: true, personName: "Walk-in Diver" });
    if (!first.ok || !second.ok) throw new Error("expected both bookings to succeed");

    const rows = await db
      .select()
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Walk-in Diver")),
      );
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.email === null)).toBe(true);

    const roster = await getTripRoster(db, shop.id, open.id);
    const walkIn = roster.find((r) => r.person.fullName === "Walk-in Diver");
    if (!walkIn) throw new Error("walk-in not on roster");
    const roles = await db
      .select()
      .from(personRoles)
      .where(eq(personRoles.personId, walkIn.person.id));
    expect(roles.map((r) => r.role)).toContain("diver");
  });

  it("rejects a full trip", async () => {
    const { db, shop, fullTrip } = await seededContext();
    const outcome = await bookVisitor(db, shop.id, fullTrip.id);
    expect(outcome).toEqual({ ok: false, reason: "trip_full" });
  });

  it("rejects new bookings while the crew has a conditions hold in place", async () => {
    const { db, shop, open } = await seededContext();
    await db
      .update(tripsWithDeleted)
      .set({ conditionsHold: true })
      .where(eq(tripsWithDeleted.id, open.id));

    expect(await bookVisitor(db, shop.id, open.id)).toEqual({
      ok: false,
      reason: "trip_unavailable",
    });
  });

  it("books multiple named divers together", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Nora Quinn",
        email: "nora@example.com",
      },
      {
        actor: "staff",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Sam Quinn",
        email: "sam@example.com",
      },
    ]);
    expect(outcome.ok).toBe(true);
    const roster = await getTripRoster(db, shop.id, open.id);
    expect(roster.map((row) => row.person.fullName)).toEqual(
      expect.arrayContaining(["Nora Quinn", "Sam Quinn"]),
    );
  });

  it("stamps a member's 'Under 18' on their seat alone, never on the person", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Ines Marlow",
        email: "ines-marlow@example.com",
      },
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Maya Marlow",
        minorDeclared: true,
      },
    ]);
    if (!outcome.ok) throw new Error("setup booking failed");
    const seats = await db
      .select({
        name: peopleWithRemoved.fullName,
        minorDeclaredAt: bookings.minorDeclaredAt,
        dateOfBirth: peopleWithRemoved.dateOfBirth,
      })
      .from(bookings)
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
      .where(eq(bookings.tripId, open.id));
    const byName = new Map(seats.map((seat) => [seat.name, seat]));
    expect(byName.get("Maya Marlow")?.minorDeclaredAt).toBeInstanceOf(Date);
    expect(byName.get("Maya Marlow")?.dateOfBirth).toBeNull();
    expect(byName.get("Ines Marlow")?.minorDeclaredAt).toBeNull();
  });

  it("keeps what the diver said this dive was for with the booking", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await createBooking(db, {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Mae Current",
      email: "mae-current@example.com",
      diveIntent: "small_life",
      reEntryAsk: "deck_word",
    });
    if (!outcome.ok) throw new Error("setup booking failed");
    const roster = await getTripRoster(db, shop.id, open.id);
    const seat = roster.find(({ booking }) => booking.id === outcome.bookingId)?.booking;
    expect(seat?.diveIntent).toBe("small_life");
    expect(seat?.reEntryAsk).toBe("deck_word");
  });

  it("does not let a reactivated seat inherit the last booking's answers", async () => {
    // A reactivated row is a *new* booking, the same rule `partyLeadBookingId`
    // and `referralSource` follow: what somebody came for in March is not what
    // they came for when they rebooked.
    const { db, shop, open } = await seededContext();
    const first = await createBooking(db, {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Mae Current",
      email: "mae-current@example.com",
      diveIntent: "a_wreck",
      reEntryAsk: "easy_first_dive",
    });
    if (!first.ok) throw new Error("setup booking failed");
    await cancelBooking(db, shop.id, first.bookingId);
    const again = await createBooking(db, {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Mae Current",
      email: "mae-current@example.com",
    });
    if (!again.ok) throw new Error("reactivation failed");
    const roster = await getTripRoster(db, shop.id, open.id);
    const seat = roster.find(({ booking }) => booking.id === again.bookingId)?.booking;
    expect(seat?.diveIntent).toBeNull();
    expect(seat?.reEntryAsk).toBeNull();
  });

  it("rejects booking the same trip twice", async () => {
    const { db, shop, open } = await seededContext();
    await bookVisitor(db, shop.id, open.id);
    const again = await bookVisitor(db, shop.id, open.id);
    expect(again).toEqual({ ok: false, reason: "already_booked" });
  });

  it("re-activates a canceled booking instead of failing", async () => {
    const { db, shop, open } = await seededContext();
    const first = await bookVisitor(db, shop.id, open.id);
    if (!first.ok) throw new Error("setup booking failed");

    const { bookings } = await import("@/db/schema");
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, first.bookingId));

    const rebook = await bookVisitor(db, shop.id, open.id);
    expect(rebook).toMatchObject({ ok: true, bookingId: first.bookingId });
  });

  it("rolls back the whole party when a later member can't book", async () => {
    const { db, shop, open } = await seededContext();
    const before = (await getTripRoster(db, shop.id, open.id)).length;
    const outcome = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Nora Quinn",
        email: "nora@example.com",
      },
      // Same email as the first member → already_booked, so the first
      // member's insert must roll back too (all-or-nothing reservation).
      {
        actor: "staff",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Nora Quinn",
        email: "nora@example.com",
      },
    ]);
    // failedIndex: 1 — the second member is the one whose insert collided
    // so a caller can highlight *that* fieldset rather than a
    // generic banner that reads as if the first diver were the problem.
    expect(outcome).toEqual({ ok: false, reason: "already_booked", failedIndex: 1 });
    expect(await getTripRoster(db, shop.id, open.id)).toHaveLength(before);
  });

  it("books several party members with no email each without colliding (task 21)", async () => {
    // Priya's kids: two more divers who left email to their parent's contact
    // (BookingPartyFields.tsx's "use the main contact's email" checkbox
    // submits nothing for that field) must not be treated as a duplicate of
    // each other, or of the lead — each gets its own person row, matching the
    // existing no-email walk-in path (`createDiver`/counter booking).
    const { db, shop, open } = await seededContext();
    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Priya Shah",
        email: "priya@example.com",
      },
      { actor: "public", shopId: shop.id, tripId: open.id, fullName: "Kid One" },
      { actor: "public", shopId: shop.id, tripId: open.id, fullName: "Kid Two" },
    ]);
    expect(outcome.ok).toBe(true);
    const roster = await getTripRoster(db, shop.id, open.id);
    const names = roster.map((row) => row.person.fullName);
    expect(names).toEqual(expect.arrayContaining(["Priya Shah", "Kid One", "Kid Two"]));
    const kids = roster.filter((row) => row.person.fullName.startsWith("Kid"));
    expect(kids.every((row) => row.person.email === null)).toBe(true);
    // Two distinct person rows, not one reused for both kids.
    expect(new Set(kids.map((row) => row.person.id)).size).toBe(2);
  });

  it("does not attach a booking to a soft-deleted person", async () => {
    const { db, shop, open } = await seededContext();
    const first = await bookVisitor(db, shop.id, open.id);
    if (!first.ok) throw new Error("setup booking failed");
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, first.bookingId));
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: nowDate() })
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.email, visitor.email)),
      );

    // The deleted record's email is free (matching createDiver): the rebooking
    // diver gets a fresh, roster-visible person, not a booking pinned to a
    // record staff can no longer see.
    const rebook = await bookVisitor(db, shop.id, open.id);
    expect(rebook.ok).toBe(true);
    if (!rebook.ok) return;
    expect(rebook.bookingId).not.toBe(first.bookingId);
    const matches = await db
      .select()
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.email, visitor.email)),
      );
    expect(matches).toHaveLength(2);
    expect(matches.filter((p) => p.deletedAt === null)).toHaveLength(1);
  });

  it("rejects unknown and canceled trips", async () => {
    const { db, shop, open } = await seededContext();
    const unknown = await bookVisitor(db, shop.id, "00000000-0000-4000-8000-000000000000");
    expect(unknown).toEqual({ ok: false, reason: "trip_unavailable" });

    const { setTripStatus } = await import("@/db/trips/trips");
    await setTripStatus(db, { shopId: shop.id, tripId: open.id, status: "cancelled" });
    const onCancelled = await bookVisitor(db, shop.id, open.id);
    expect(onCancelled).toEqual({ ok: false, reason: "trip_unavailable" });
  });

  it("rejects a trip that has already departed", async () => {
    // A stale schedule tab, a slow form post, a bookmarked booking URL — the
    // seat has to be refused once the boat has left, and refused with the same
    // word as every other "this trip isn't selling seats" state, so no caller
    // has to distinguish sailed from cancelled to say something honest.
    const { db, shop, open } = await seededContext();
    const departed = new Date(nowDate().getTime() - 2 * 60 * 60 * 1000);
    await db
      .update(tripsWithDeleted)
      .set({ startsAt: departed, endsAt: new Date(departed.getTime() + 60 * 60 * 1000) })
      .where(eq(tripsWithDeleted.id, open.id));

    expect(await bookVisitor(db, shop.id, open.id)).toEqual({
      ok: false,
      reason: "trip_unavailable",
    });
    expect(await getTripRoster(db, shop.id, open.id)).not.toContainEqual(
      expect.objectContaining({ person: expect.objectContaining({ fullName: visitor.fullName }) }),
    );
  });

  /**
   * Cross-tenant: the shop id and the trip id arrive from different places (a
   * session and a URL), so a copied or guessed trip id from a *real* rival
   * shop is the adversarial case — a nonexistent id proves nothing, because
   * the row simply isn't there. `createBookingRecord` matches on both columns
   * at once, so the rival's genuinely-bookable departure reads as no trip at
   * all from this shop, and the refusal never says "wrong shop" either: a
   * distinguishable answer would confirm the trip exists somewhere.
   */
  async function rivalShopWithOpenTrip(db: AppDb) {
    const [rival] = await db
      .insert(shops)
      .values({ name: "Rival Reef", slug: "rival-reef-bookings", timezone: "America/New_York" })
      .returning();
    if (!rival) throw new Error("rival shop insert failed");
    const startsAt = new Date(nowDate().getTime() + 30 * 24 * 60 * 60 * 1000);
    const trip = await createTrip(db, {
      shopId: rival.id,
      title: "Rival Reef — two-tank",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
      capacity: 8,
      plannedDives: 2,
    });
    if (!trip) throw new Error("rival trip insert failed");
    return { rival, trip };
  }

  it("never books one shop's diver into another shop's real, open trip", async () => {
    const { db, shop } = await seededContext();
    const { rival, trip } = await rivalShopWithOpenTrip(db);
    const before = await db.select({ id: bookings.id }).from(bookings);

    expect(await bookVisitor(db, shop.id, trip.id)).toEqual({
      ok: false,
      reason: "trip_unavailable",
    });

    // Nothing landed anywhere — not on the rival's roster under this shop's
    // id, and not on this shop's books either.
    const after = await db.select({ id: bookings.id }).from(bookings);
    expect(after).toHaveLength(before.length);
    expect(await getTripRoster(db, rival.id, trip.id)).toHaveLength(0);
  });

  it("rolls a party booking back whole when a later member names another shop's trip", async () => {
    const { db, shop, open } = await seededContext();
    const { rival, trip } = await rivalShopWithOpenTrip(db);
    const beforeBookings = await db.select({ id: bookings.id }).from(bookings);
    const beforePeople = await db.select({ id: peopleWithRemoved.id }).from(peopleWithRemoved);

    // The first member is a perfectly good booking on this shop's own trip —
    // so there is real written work for the rollback to undo when the second
    // member's trip id turns out to belong to someone else. failedIndex 1
    // points at the fieldset that actually broke.
    expect(
      await createBookingParty(db, [
        {
          actor: "public",
          shopId: shop.id,
          tripId: open.id,
          fullName: "Nora Quinn",
          email: "nora@example.com",
        },
        {
          actor: "public",
          shopId: shop.id,
          tripId: trip.id,
          fullName: "Sam Quinn",
          email: "sam@example.com",
        },
      ]),
    ).toEqual({ ok: false, reason: "trip_unavailable", failedIndex: 1 });

    // All of it, or none of it: the first member's booking *and* the person
    // row minted for them are gone, and the rival's roster never saw anyone.
    expect(await db.select({ id: bookings.id }).from(bookings)).toHaveLength(beforeBookings.length);
    expect(await db.select({ id: peopleWithRemoved.id }).from(peopleWithRemoved)).toHaveLength(
      beforePeople.length,
    );
    expect((await getTripRoster(db, shop.id, open.id)).map((r) => r.person.fullName)).not.toContain(
      "Nora Quinn",
    );
    expect(await getTripRoster(db, rival.id, trip.id)).toHaveLength(0);
  });
});

/**
 * **Both sides of "is this diver returning?" must come from one clock.**
 *
 * The diver's thread decides it by asking whether `rental_fit_profiles.
 * fit_stated_at` predates `bookings.created_at` (ADR
 * 20260904-reef-all-the-way-down, D15). The first is written through
 * `nowDate()`; the second was a `defaultNow()` column, stamped by Postgres,
 * which `DIVEDAY_CLOCK` cannot reach — the hazard `dbNow`'s docblock in
 * `src/test/db.ts` describes as comparing "a frozen instant against a live
 * one".
 *
 * Under the harness the frozen instant sits weeks behind the wall clock, so
 * every fit read as last season's, every diver read as returning, and the gear
 * step disappeared from the thread fleet-wide. `e2e/nitrox.spec.ts` is what
 * noticed, by waiting on a disclosure that no longer rendered.
 *
 * This asserts the property that stops it rather than the symptom: a booking's
 * own stamp comes from the same clock every other timestamp in that insert
 * does. Without the fix `created_at` is the live clock and this fails by the
 * width of the harness's freeze.
 */
describe("createBooking stamps its own clock (D15's comparison)", () => {
  it("writes created_at from the application clock, not the database's", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await bookVisitor(db, shop.id, open.id);
    if (!outcome.ok) throw new Error("booking refused");

    const [row] = await db
      .select({ createdAt: bookings.createdAt })
      .from(bookings)
      .where(eq(bookings.id, outcome.bookingId));
    if (!row) throw new Error("booking row vanished");

    // The unit harness freezes the application clock (src/test/global-setup),
    // so an app-stamped column lands on that instant and a database-stamped
    // one lands on wall time. A second of slack covers the round trip without
    // admitting the weeks-wide gap this exists to catch.
    expect(Math.abs(row.createdAt.getTime() - nowDate().getTime())).toBeLessThan(1000);
  });

  /**
   * The comparison the thread actually makes, end to end: a diver who states
   * their fit *after* booking is not a returning diver, however the clocks are
   * set. This is the assertion that fails loudest if either side moves back to
   * `defaultNow()`.
   */
  it("leaves a fit stated after the booking looking newer than it", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await bookVisitor(db, shop.id, open.id);
    if (!outcome.ok) throw new Error("booking refused");

    const [booking] = await db
      .select({ createdAt: bookings.createdAt, personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, outcome.bookingId));
    if (!booking) throw new Error("booking row vanished");

    const saved = await recordRentalFit(db, {
      shopId: shop.id,
      personId: booking.personId,
      rentsBcd: true,
      rentsRegulator: false,
      rentsWetsuit: false,
      rentsMask: false,
      rentsFins: false,
      rentsWeights: false,
      rentsDiveComputer: false,
      rentsGopro: false,
      rentsDrysuit: false,
      rentsHood: false,
      rentsGloves: false,
      rentsTorch: false,
      rentsSmb: false,
      bcdSize: fitSize.parse("M"),
    });
    expect(saved?.fitStatedAt).toBeInstanceOf(Date);
    // Not "greater than": one frozen clock writes both, so they are equal, and
    // equal is the right answer — a fit stated in the same session as the
    // booking is not last season's. The page's test is a strict `<`.
    expect(saved?.fitStatedAt?.getTime()).toBeGreaterThanOrEqual(booking.createdAt.getTime());
  });
});

describe("createBooking referral attribution (issue #1285)", () => {
  async function referralOf(db: AppDb, bookingId: string) {
    const [row] = await db
      .select({ referralSource: bookings.referralSource })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    return row?.referralSource ?? null;
  }

  it("records the partner whose link sent the diver", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await createBooking(db, {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      ...visitor,
      referralSource: "coral-sands",
    });
    if (!outcome.ok) throw new Error("booking refused");
    expect(await referralOf(db, outcome.bookingId)).toBe("coral-sands");
  });

  it("records nothing for the ordinary booking nobody referred", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await bookVisitor(db, shop.id, open.id);
    if (!outcome.ok) throw new Error("booking refused");
    expect(await referralOf(db, outcome.bookingId)).toBeNull();
  });

  /**
   * The value arrives from a cookie, so it is normalised on the way in rather
   * than trusted. A hostile one must reach the column as a slug or not at all —
   * this is a third party's identity stored against a person's booking.
   */
  it("normalizes a hostile cookie value rather than storing it", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await createBooking(db, {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      ...visitor,
      referralSource: "<script>alert(1)</script>",
    });
    if (!outcome.ok) throw new Error("booking refused");
    expect(await referralOf(db, outcome.bookingId)).toBe("script-alert-1-script");
  });

  it("books normally when the cookie holds nothing that slugs", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await createBooking(db, {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      ...visitor,
      referralSource: "   !!!   ",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(await referralOf(db, outcome.bookingId)).toBeNull();
  });

  /**
   * A reactivated row is a *new* booking — the same reasoning that clears its
   * party membership and its claim. A partner who did not send this visit must
   * not inherit credit for it from the seat's earlier life.
   */
  it("re-attributes a reactivated seat to this booking, not the canceled one", async () => {
    const { db, shop, open } = await seededContext();
    const first = await createBooking(db, {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      ...visitor,
      referralSource: "coral-sands",
    });
    if (!first.ok) throw new Error("booking refused");
    await cancelBooking(db, shop.id, first.bookingId);

    const again = await createBooking(db, {
      actor: "public",
      shopId: shop.id,
      tripId: open.id,
      ...visitor,
    });
    if (!again.ok) throw new Error("re-booking refused");
    expect(again.bookingId).toBe(first.bookingId);
    expect(await referralOf(db, again.bookingId)).toBeNull();
  });
});

describe("createBooking by identity (returning diver, no re-entry)", () => {
  async function seedDiver(db: AppDb, shopId: string) {
    const diver = await createDiver(db, {
      shopId,
      fullName: "Rey Marlin",
      email: "rey@example.com",
    });
    if (!diver) throw new Error("diver setup failed");
    return diver;
  }

  it("books an existing person by id and reuses the one row", async () => {
    const { db, shop, open } = await seededContext();
    const diver = await seedDiver(db, shop.id);
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      personId: diver.id,
    });
    expect(outcome).toMatchObject({ ok: true, personName: "Rey Marlin" });

    const roster = await getTripRoster(db, shop.id, open.id);
    expect(roster.map((r) => r.person.id)).toContain(diver.id);
    // The whole point of the picker: no second person is minted.
    const matches = await db
      .select()
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.email, "rey@example.com")),
      );
    expect(matches).toHaveLength(1);
  });

  it("rejects an unknown person id", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      personId: "00000000-0000-4000-8000-000000000000",
    });
    expect(outcome).toEqual({ ok: false, reason: "person_not_found" });
  });

  it("refuses a soft-deleted person (invisible on the roster)", async () => {
    const { db, shop, open } = await seededContext();
    const diver = await seedDiver(db, shop.id);
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, diver.id));
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      personId: diver.id,
    });
    expect(outcome).toEqual({ ok: false, reason: "person_not_found" });
  });

  it("rejects re-booking the same trip by identity", async () => {
    const { db, shop, open } = await seededContext();
    const diver = await seedDiver(db, shop.id);
    await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      personId: diver.id,
    });
    const again = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      personId: diver.id,
    });
    expect(again).toEqual({ ok: false, reason: "already_booked" });
  });

  it("rejects a full trip by identity", async () => {
    const { db, shop, fullTrip } = await seededContext();
    const diver = await seedDiver(db, shop.id);
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: fullTrip.id,
      personId: diver.id,
    });
    expect(outcome).toEqual({ ok: false, reason: "trip_full" });
  });
});

describe("getBookingForTrip (the confirmation panel's read)", () => {
  it("answers a live booking on this shop's trip, and nothing under another shop's id", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    const [other] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-shop-booking-for-trip-test", timezone: "UTC" })
      .returning();
    if (!other) throw new Error("second shop setup failed");

    const found = await getBookingForTrip(db, {
      shopId: shop.id,
      tripId: open.id,
      bookingId: booked.bookingId,
    });
    expect(found?.person.fullName).toBe("Nora Quinn");
    expect(
      await getBookingForTrip(db, {
        shopId: other.id,
        tripId: open.id,
        bookingId: booked.bookingId,
      }),
    ).toBeNull();

    await cancelBooking(db, shop.id, booked.bookingId);
    expect(
      await getBookingForTrip(db, {
        shopId: shop.id,
        tripId: open.id,
        bookingId: booked.bookingId,
      }),
    ).toBeNull();
  });
});

/**
 * **What holds a seat** — `seatHeld` (`src/db/trips/trips-queries.ts`).
 *
 * Before it, every capacity count in the app asked "is this booking not
 * cancelled?", which was five spellings of one question and the wrong answer to
 * it the day the counter got a way to release a seat: a diver a staffer had
 * said was not coming still filled a place on the boat, so the wait-list invite
 * beside the mark would have dead-ended at `trip_full` the moment somebody
 * accepted it.
 */
describe("seat capacity counts only the seats somebody holds", () => {
  it("sells the seat a no-show released, on a boat that was full a moment before", async () => {
    const { db, shop, fullTrip } = await seededContext();
    expect(await bookVisitor(db, shop.id, fullTrip.id)).toEqual({
      ok: false,
      reason: "trip_full",
    });

    // The counter's own write, as a bare status change: the question here is
    // what the capacity predicate reads, not how the status got there
    // (`src/features/boarding/no-show.test.ts` owns the writer and its gate).
    const roster = await getTripRoster(db, shop.id, fullTrip.id);
    const released = roster[0];
    if (!released) throw new Error("expected the full trip to have a roster");
    await db
      .update(bookings)
      .set({ status: "no_show" })
      .where(eq(bookings.id, released.booking.id));

    expect(await bookVisitor(db, shop.id, fullTrip.id)).toMatchObject({ ok: true });
  });

  /**
   * The seat the released diver had is *one* seat, not a hole in the gate: a
   * second visitor still meets the full boat. The failure this guards against
   * is an oversell, which is the same predicate read the other way round.
   */
  it("frees exactly the one seat, and refuses the next diver after it", async () => {
    const { db, shop, fullTrip } = await seededContext();
    const roster = await getTripRoster(db, shop.id, fullTrip.id);
    const released = roster[0];
    if (!released) throw new Error("expected the full trip to have a roster");
    await db
      .update(bookings)
      .set({ status: "no_show" })
      .where(eq(bookings.id, released.booking.id));

    expect(await bookVisitor(db, shop.id, fullTrip.id)).toMatchObject({ ok: true });
    expect(
      await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: fullTrip.id,
        fullName: "Ivo Marsh",
        email: "ivo@example.com",
      }),
    ).toEqual({ ok: false, reason: "trip_full" });
  });

  it("still frees a canceled seat, which never held one", async () => {
    const { db, shop, fullTrip } = await seededContext();
    const roster = await getTripRoster(db, shop.id, fullTrip.id);
    const given = roster[0];
    if (!given) throw new Error("expected the full trip to have a roster");
    await cancelBooking(db, shop.id, given.booking.id);

    expect(await bookVisitor(db, shop.id, fullTrip.id)).toMatchObject({ ok: true });
  });
});
