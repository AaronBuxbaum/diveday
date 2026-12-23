import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { bookings, tripAssignments } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { checkInBooking, undoCheckInBooking } from "@/features/boarding/check-in/store";
import { markBookingNoShow } from "@/features/boarding/no-show";
import { nowMs } from "@/lib/time/clock";
import {
  clearAnswers,
  manifestContext,
  manifestCrewSeat,
} from "@/test/substrate-fixtures/db/manifests-test-fixtures";
import { standingArrivalStatus } from "./arrival-provenance";
import { activityCodesFor, statusOf } from "./manifest-trail.test-support";
import {
  getTripManifest,
  onTheWaterByRollCall,
  recordCrewRollCall,
  recordRollCall,
} from "./manifests";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

describe("trip manifest and roll call (in-memory PGlite)", () => {
  /**
   * **The desk said not here; the crew says aboard. The crew wins, and the seat
   * comes back with them**.
   *
   * `markBookingNoShow` releases the seat on the confirm tap — `no_show` leaves
   * the held seats (`seatIsHeld`), so a walk-in can buy it. Nothing on the boarding path
   * read booking status: readiness does not, and `getTripRoster` drops only
   * cancelled rows, so the released seat stayed on the manifest as a tappable
   * name and boarding it put capacity plus one on the water with the seat count
   * still saying the boat was full at capacity. The tap is not refused — a crew
   * member looking at a body is the best evidence this product has — so it
   * takes the release back instead.
   */
  it("takes a released seat back when the crew board the diver the counter wrote off", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.booking.id });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });

    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        now: reef.startsAt,
      }),
    ).toMatchObject({ ok: true });
    expect(await statusOf(db, booking.booking.id)).toBe("no_show");

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(await statusOf(db, booking.booking.id)).toBe("booked");
    // The trail keeps both taps, and the second one is its own line: "who
    // released this seat, and who took it back" is asked at a desk with a
    // stranger standing at it. (The demo booking arrives with a trail of its
    // own, so this asks what was added rather than what the whole list is.)
    expect(await activityCodesFor(db, booking.booking.id)).toEqual(
      expect.arrayContaining(["booking_no_show", "booking_no_show_boarded"]),
    );
  });

  /**
   * **The seat comes back as what it was, at the rail as at the desk**. The restore
   * writes `booked` and the `arrived` row the
   * release never touched still stands, so the counter's diver stays checked in.
   */
  it("puts a diver the desk had checked in back as checked in when the crew board them", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.booking.id });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });
    const checkedIn = await checkInBooking(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      now: reef.startsAt,
    });
    if (!checkedIn.ok) throw new Error(`check-in refused: ${checkedIn.reason}`);
    await markBookingNoShow(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      now: reef.startsAt,
    });
    expect(await statusOf(db, booking.booking.id)).toBe("no_show");

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(await statusOf(db, booking.booking.id)).toBe("booked");
    expect(
      await standingArrivalStatus(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
      }),
    ).toBe("arrived");
  });

  it("puts a diver the desk had cleared back as booked when the crew board them", async () => {
    // The arrival trail's newest word is the one read: a check-in the desk
    // then took back is no check-in, so the seat is `booked` again.
    const { db, shop, reef, booking, staff } = await manifestContext();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.booking.id });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });
    const checkedIn = await checkInBooking(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      now: reef.startsAt,
    });
    if (!checkedIn.ok) throw new Error(`check-in refused: ${checkedIn.reason}`);
    const undone = await undoCheckInBooking(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      now: reef.startsAt,
    });
    if (!undone.ok) throw new Error(`undo refused: ${undone.reason}`);
    await markBookingNoShow(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      now: reef.startsAt,
    });

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(await statusOf(db, booking.booking.id)).toBe("booked");
    expect(
      await standingArrivalStatus(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
      }),
    ).not.toBe("arrived");
  });

  /**
   * **The same ordering when the crew get there second, for the statement that
   * is not a boarding**.
   *
   * `noShowGate` refuses the desk when the crew have already recorded a diver
   * as not back aboard. For one slice the mirror act covered only `boarded`, so
   * the desk-first ordering left a `no_show` standing over a diver in the
   * water: the seat had left the held seats (`seatIsHeld`) at the desk's tap, the
   * counter had already offered it to the wait list, and the glossary's promise
   * that the mark "cannot co-exist with a boarding at any checkpoint" was
   * false.
   *
   * Not the unlucky ordering — the expected one. The desk's door is open for
   * six hours after departure, and the offline manifest exists precisely
   * because after-dive marks are made with no signal and sync hours later.
   */
  it("takes a released seat back when the crew record the diver missing after a dive", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();

    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        now: reef.startsAt,
      }),
    ).toMatchObject({ ok: true });
    expect(await statusOf(db, booking.booking.id)).toBe("no_show");

    // No waiver on this seat, deliberately: readiness gates the boarded tap at
    // the dock and nothing else, so "did not come back from dive one" is
    // recordable on a diver whose paperwork never cleared.
    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
        checkpoint: "after_dive_1",
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(await statusOf(db, booking.booking.id)).toBe("booked");
    // **Its own trail line.** At 18:00 "the boat carried somebody the desk had
    // written off" and "the desk wrote off somebody the crew then reported
    // missing" are the two facts an owner has to tell apart, and only one of
    // them is still an open question.
    const codes = await activityCodesFor(db, booking.booking.id);
    expect(codes).toEqual(
      expect.arrayContaining(["booking_no_show", "booking_no_show_missing_after_dive"]),
    );
    expect(codes).not.toContain("booking_no_show_boarded");
  });

  /**
   * **And the dock's own `not_boarded` still does not**, which is the asymmetry
   * the whole fix rests on: there the word means "never left the dock", so the
   * crew are agreeing with the desk rather than contradicting it. A rule that
   * read `not_boarded` without its checkpoint would undo every walk-away the
   * desk ever recorded.
   */
  it("leaves the release alone when the crew mark the diver ashore at the dock", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();

    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        now: reef.startsAt,
      }),
    ).toMatchObject({ ok: true });

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(await statusOf(db, booking.booking.id)).toBe("no_show");
    expect(await activityCodesFor(db, booking.booking.id)).not.toContain(
      "booking_no_show_missing_after_dive",
    );
  });

  /**
   * Releasing a seat is the desk's act, with its own gate and its own confirm
   * tap. A mis-tap at the rail corrects the head count; it must never sell a
   * diver's seat out from under them.
   */
  it("does not release the seat again when the crew correct a boarding", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.booking.id });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });
    await markBookingNoShow(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      now: reef.startsAt,
    });
    const board = {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
    };
    await recordRollCall(db, { ...board, status: "boarded" });

    await expect(recordRollCall(db, { ...board, status: "not_boarded" })).resolves.toMatchObject({
      ok: true,
    });

    expect(await statusOf(db, booking.booking.id)).toBe("booked");
  });

  /**
   * **The manifest says which of its names the desk wrote off** (`dive-domain-expert` review
   * 20260911).
   *
   * The roster keeps every non-cancelled booking on purpose, so a released
   * seat is still a row — and until this flag it was a row indistinguishable
   * from a diver still walking down the dock, because `checkedIn` was the only
   * booking signal the manifest carried. The crew then count heads against a
   * name the counter settled. Boarding takes the release back, which is why
   * the flag has to come off the same read rather than from a rule of its own.
   */
  it("marks the counter's released seat on the manifest, and unmarks it when the rail boards them", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.booking.id });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });
    const diverOn = async () =>
      (await getTripManifest(db, shop.id, reef.id))?.divers.find(
        (diver) => diver.bookingId === booking.booking.id,
      );
    expect(await diverOn()).toMatchObject({ notHere: false });

    await markBookingNoShow(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      now: reef.startsAt,
    });

    expect(await diverOn()).toMatchObject({ notHere: true });
    // Nobody at the boat has spoken for them yet, so they are the one name in
    // the head count's denominator that is not a body to expect. They stay in
    // `awaiting`: the crew's statement is still what closes the checkpoint.
    expect((await getTripManifest(db, shop.id, reef.id))?.summary).toMatchObject({ notHere: 1 });

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(await diverOn()).toMatchObject({ notHere: false });
    expect((await getTripManifest(db, shop.id, reef.id))?.summary).toMatchObject({ notHere: 0 });
  });

  /**
   * **The diver's own "running late" reaches the captain**, and only
   * while the seat is still one to arrive: the manifest reads the column
   * through `runningLateShown`, so a seat the desk released stops carrying it
   * on the same read. It moves no count either way.
   */
  it("carries a running-late word onto the row, and drops it once the desk releases the seat", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    // A seat still to arrive: the demo checks some of this boat in already.
    const booking = (await getTripRoster(db, shop.id, reef.id)).find(
      (seat) => seat.booking.status === "booked",
    );
    if (!booking) throw new Error("no demo seat still to arrive");
    const saidAt = new Date(reef.startsAt.getTime() - 20 * 60_000);
    const before = await getTripManifest(db, shop.id, reef.id);
    await db
      .update(bookings)
      .set({ runningLateAt: saidAt })
      .where(eq(bookings.id, booking.booking.id));
    const diverOn = async () =>
      (await getTripManifest(db, shop.id, reef.id))?.divers.find(
        (diver) => diver.bookingId === booking.booking.id,
      );
    expect((await diverOn())?.runningLateAt).toEqual(saidAt);
    expect((await getTripManifest(db, shop.id, reef.id))?.summary).toEqual(before?.summary);

    await markBookingNoShow(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      now: reef.startsAt,
    });
    expect((await diverOn())?.runningLateAt).toBeNull();
  });

  /**
   * **The desk-first ordering, on the trail the mirror act could not see**.
   *
   * The refusal above reads both halves of the head count; the act that undoes
   * a release read only the diver half. So a staffer who holds a seat on the
   * trip they crew had the one ordering nothing closed: marked absent at the
   * desk, then boarded at the rail, and the release stood. The seat had left
   * the held seats (`seatIsHeld`) and was sellable to a walk-in while its holder was on
   * the boat, and every reader that counts a dive day struck the day — which
   * is a divemaster diving five days running being handed the single-day
   * flying wait.
   *
   * Nor is it the unlucky ordering. The desk's door does not open until the
   * boat has left, and a crew member who went straight to the boat never
   * passed the counter; their own seat is also the one readiness refuses at the
   * dock, so the crew list is often the only place a boarding for them can be
   * written at all.
   */
  it("takes a released seat back when the crew board the staffer the counter wrote off", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id })
      .onConflictDoNothing();
    const [seat] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        status: "booked",
      })
      .returning({ id: bookings.id });
    if (!seat) throw new Error("expected the crew member's own seat");

    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId: seat.id,
        recordedByPersonId: staff.id,
        now: reef.startsAt,
      }),
    ).toMatchObject({ ok: true });
    expect(await statusOf(db, seat.id)).toBe("no_show");

    await expect(
      recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(await statusOf(db, seat.id)).toBe("booked");
    // The same trail line the diver path writes, for the same reason: "who
    // released this seat, and who took it back" is asked at a desk with a
    // stranger standing at it.
    expect(await activityCodesFor(db, seat.id)).toEqual(
      expect.arrayContaining(["booking_no_show", "booking_no_show_boarded"]),
    );
  });

  /**
   * And the after-dive half, which is the one that matters at 18:00: a crew
   * member the head count says did not come back from a dive, with a `no_show`
   * standing over them. `standingResultMeansSailed` is the single predicate
   * both reclaims apply, so this and the refusal cannot disagree about a human.
   */
  it("takes a released seat back when the crew record a staffer missing after a dive", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id })
      .onConflictDoNothing();
    const [seat] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        status: "booked",
      })
      .returning({ id: bookings.id });
    if (!seat) throw new Error("expected the crew member's own seat");

    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId: seat.id,
        recordedByPersonId: staff.id,
        now: reef.startsAt,
      }),
    ).toMatchObject({ ok: true });

    await expect(
      recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
        checkpoint: "after_dive_1",
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(await statusOf(db, seat.id)).toBe("booked");
    const codes = await activityCodesFor(db, seat.id);
    expect(codes).toEqual(
      expect.arrayContaining(["booking_no_show", "booking_no_show_missing_after_dive"]),
    );
    expect(codes).not.toContain("booking_no_show_boarded");
  });

  /**
   * **One direction only**, the crew counterpart of the dock asymmetry above.
   * At `departure` the crew's `not_boarded` agrees with the desk — the staffer
   * never sailed — so it must not hand back a seat the desk deliberately
   * released, and a `cleared` (an undo of a mis-tap) must not either.
   * Releasing a seat is the desk's act, with its own gate and its own confirm
   * tap.
   */
  it("leaves a released seat released when the crew agree the staffer never sailed", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id })
      .onConflictDoNothing();
    const [seat] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        status: "booked",
      })
      .returning({ id: bookings.id });
    if (!seat) throw new Error("expected the crew member's own seat");

    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId: seat.id,
        recordedByPersonId: staff.id,
        now: reef.startsAt,
      }),
    ).toMatchObject({ ok: true });

    await expect(
      recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(await statusOf(db, seat.id)).toBe("no_show");

    await expect(
      recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        recordedByPersonId: staff.id,
        status: "cleared",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(await statusOf(db, seat.id)).toBe("no_show");
  });

  // An opaque undo retains independent evidence but cannot confirm attendance.
  it("retains late aboard evidence when an opaque cleared statement proves no target", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    const seat = await manifestCrewSeat(db, {
      shopId: shop.id,
      tripId: reef.id,
      staffId: staff.id,
    });
    const now = nowMs();

    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId: seat.id,
        recordedByPersonId: staff.id,
        now: reef.startsAt,
      }),
    ).toMatchObject({ ok: true });

    // A retained cleared statement has no named target or causal basis.
    await expect(
      recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        recordedByPersonId: staff.id,
        status: "cleared",
        occurredAt: new Date(now - 20 * 60 * 1000),
      }),
    ).resolves.toMatchObject({ ok: true });

    // An independent offline device reports aboard; clocks cannot prove this was the target.
    await expect(
      recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        recordedByPersonId: staff.id,
        status: "boarded",
        source: "offline",
        clientEventId: "cccccccc-1111-4111-8111-cccccccccccc",
        offlineSnapshotSavedAt: new Date(now - 2 * 60 * 60 * 1000),
        occurredAt: new Date(now - 35 * 60 * 1000),
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(
      await onTheWaterByRollCall(db, { shopId: shop.id, tripId: reef.id, bookingId: seat.id }),
    ).toBeNull();
    const shown = (await getTripManifest(db, shop.id, reef.id))?.crew.find(
      (row) => row.id === staff.id,
    );
    expect(shown?.rollCall).toBeUndefined();
    expect(shown?.rollCallContext).toMatchObject({ conflict: false });
    expect(shown?.rollCallContext?.evidence.map((item) => item.status).sort()).toEqual([
      "boarded",
      "cleared",
    ]);
    expect(shown?.rollCallContext?.observedEvidenceIds).toContain(
      "client:cccccccc-1111-4111-8111-cccccccccccc",
    );
    expect(await statusOf(db, seat.id)).toBe("booked");
    expect(await activityCodesFor(db, seat.id)).toContain("booking_no_show_boarded");
  });

  /**
   * A seat given up is never re-seated by a boarding, on either trail: the
   * lookup carries the same cancelled-booking guard `onTheWaterByRollCall`
   * does, so the two halves cannot disagree about whether the seat is still
   * this person's to hold.
   */
  it("leaves a canceled seat canceled when the crew board its holder", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id })
      .onConflictDoNothing();
    const [seat] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        status: "cancelled",
      })
      .returning({ id: bookings.id });
    if (!seat) throw new Error("expected the crew member's canceled seat");

    await expect(
      recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(await statusOf(db, seat.id)).toBe("cancelled");
  });

  /**
   * **The ordinary dock shape: a divemaster crews the morning boat and has
   * paid for a seat on the afternoon one.** The lookup is filtered on this
   * trip, so counting them onto the 08:00 must not touch the 14:00 — and
   * `bookings_trip_person_unique` is per departure, so both seats coexist.
   */
  it("reclaims only the seat on the departure the crew counted them onto", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const other = trips.find((trip) => trip.id !== reef.id);
    if (!other) throw new Error("expected a second demo departure");
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id })
      .onConflictDoNothing();
    const [elsewhere] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: other.id,
        personId: staff.id,
        status: "no_show",
      })
      .returning({ id: bookings.id });
    if (!elsewhere) throw new Error("expected the staffer's seat on the other departure");

    await expect(
      recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(await statusOf(db, elsewhere.id)).toBe("no_show");
  });
});
