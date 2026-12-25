import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { standingArrivalStatus } from "@/db/boarding/arrival-provenance";
import { listDepartureBoardedBookingIds, recordRollCall } from "@/db/boarding/manifests";
import {
  bookingArrivalEvents,
  bookings,
  rollCallEventsBothSubjects,
  tripsWithDeleted,
} from "@/db/schema/index";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { nowDate } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { fileScopedShopContext, type seededShopContext } from "@/test/db";
import { checkInBooking, listCheckInQueue, undoCheckInBooking } from "./store";
import { HOUR } from "./store.test-support";

const clearAnswers = emptyMedicalAnswers(RSTC_QUESTIONNAIRE);

async function context(source: Awaited<ReturnType<typeof seededShopContext>> = ctx) {
  const { db, shop } = source;
  const trips = await upcomingTripsWithCounts(db, shop.id);
  const reef = trips.find((trip) => trip.title === "Two-Tank Reef — Molasses & French");
  if (!reef) throw new Error("seeded reef trip missing");
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("seeded staff missing");
  const [booking] = await getTripRoster(db, shop.id, reef.id);
  if (!booking) throw new Error("seeded booking missing");
  return {
    db,
    shop,
    reef,
    staff: staff.person,
    booking: booking.booking,
    personName: booking.person.fullName,
  };
}

const ctx = fileScopedShopContext();

/**
 * **The counter with no signal** (ADR 20260907-the-counter-survives-offline).
 *
 * Every test here drives the *same* two functions the live counter drives,
 * with `source: "offline"` and the three fields a queue carries. That is the
 * point of the design, so it is the shape of the coverage: what the offline
 * branch adds is idempotency, a staleness bound and two orderings, and each of
 * them is a way a queued tap can be wrong hours after somebody made it.
 */
describe("a counter arrival queued with no signal", () => {
  const MINUTE = 60 * 1000;

  /** A seat whose waiver is signed, so readiness clears it. */
  async function readySeat() {
    const ctx = await context();
    const issued = await issueWaiverRequest(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.booking.id,
    });
    if (!issued.ok) throw new Error("waiver request refused");
    await completeWaiver(ctx.db, issued.key, {
      signerName: ctx.personName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });
    return ctx;
  }

  /**
   * One queued tap's three offline fields, plausible by construction: the
   * copy was saved ten minutes before the tap, which is the order
   * `offlineEventOutOfBounds` requires. Overriding `occurredAt` moves the
   * saved time with it, so a test that means to move the *tap* does not
   * accidentally test the staleness bound instead.
   */
  function queued(overrides: { occurredAt?: Date; clientEventId?: string } = {}) {
    const occurredAt = overrides.occurredAt ?? new Date(nowDate().getTime() - 30 * MINUTE);
    return {
      source: "offline" as const,
      clientEventId: "clientEventId" in overrides ? overrides.clientEventId : crypto.randomUUID(),
      occurredAt,
      offlineSnapshotSavedAt: new Date(occurredAt.getTime() - 10 * MINUTE),
    };
  }

  it("applies a queued arrival, and applies it exactly once however often it is retried", async () => {
    const { db, shop, staff, booking } = await readySeat();
    const event = queued();

    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...event,
      }),
    ).resolves.toMatchObject({ ok: true, bookingId: booking.id });

    expect(
      await standingArrivalStatus(db, {
        shopId: shop.id,
        tripId: booking.tripId,
        bookingId: booking.id,
      }),
    ).toBe("arrived");

    // The sync response never reached the boat and the batch was sent again.
    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...event,
      }),
    ).resolves.toMatchObject({ ok: true, duplicate: true });

    const trail = await db
      .select()
      .from(bookingArrivalEvents)
      .where(eq(bookingArrivalEvents.bookingId, booking.id));
    expect(trail).toHaveLength(1);
    expect(trail[0]).toMatchObject({ status: "arrived", source: "offline" });
    expect(trail[0]?.clientEventId).toBe(event.clientEventId);
  });

  /**
   * The one rule this whole feature is built around: *an arrival is never
   * promoted to aboard by the queue.* Asserted against the tables rather than
   * against a code path, because a code path can be rewritten and this is the
   * property that must survive the rewrite.
   */
  it("puts nobody on a boat — a queued arrival writes no roll-call row at all", async () => {
    const { db, shop, reef, staff, booking } = await readySeat();
    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...queued(),
      }),
    ).resolves.toMatchObject({ ok: true });

    const boarded = await listDepartureBoardedBookingIds(db, shop.id, [reef.id]);
    expect(boarded.has(booking.id)).toBe(false);
    const rollCall = await db
      .select()
      .from(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.bookingId, booking.id));
    expect(rollCall).toHaveLength(0);
    const [queue] = await listCheckInQueue(db, shop.id, { query: booking.id });
    expect(queue).toMatchObject({ bookingStatus: "booked", checkedIn: true, boarded: false });
  });

  /**
   * **Readiness is re-read when the batch lands, not when the tap happened.**
   * A device holding a copy up to a fortnight old cannot know that a refund
   * landed or a card expired since; the server can, and refuses.
   */
  it("refuses a queued arrival for a diver readiness no longer clears", async () => {
    const { db, shop, staff, booking } = await context();
    const outcome = await checkInBooking(db, {
      shopId: shop.id,
      bookingId: booking.id,
      recordedByPersonId: staff.id,
      ...queued(),
    });
    expect(outcome).toMatchObject({ ok: false, reason: "not_ready" });
    const trail = await db
      .select()
      .from(bookingArrivalEvents)
      .where(eq(bookingArrivalEvents.bookingId, booking.id));
    expect(trail).toHaveLength(0);
  });

  it("refuses a tap whose own clocks put it outside the plausible window", async () => {
    const { db, shop, staff, booking } = await readySeat();
    const occurredAt = new Date(nowDate().getTime() - 30 * MINUTE);
    // A copy that claims to have been saved *after* the tap taken from it.
    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...queued({ occurredAt }),
        offlineSnapshotSavedAt: new Date(occurredAt.getTime() + HOUR),
      }),
    ).resolves.toEqual({ ok: false, reason: "snapshot_invalid" });

    // And one with no idempotency key at all, which cannot be applied safely.
    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...queued({ clientEventId: undefined }),
      }),
    ).resolves.toEqual({ ok: false, reason: "snapshot_invalid" });
  });

  it("refuses an undo whose own clocks put it outside the plausible window", async () => {
    const { db, shop, staff, booking } = await readySeat();
    const seat = { shopId: shop.id, bookingId: booking.id, recordedByPersonId: staff.id };
    await expect(checkInBooking(db, seat)).resolves.toMatchObject({ ok: true });
    await expect(
      undoCheckInBooking(db, { ...seat, ...queued({ clientEventId: undefined }) }),
    ).resolves.toEqual({ ok: false, reason: "snapshot_invalid" });
  });

  it("judges a reopened seat's queued arrival against the seat's earlier life too", async () => {
    const { db, shop, staff, booking } = await readySeat();
    const seat = { shopId: shop.id, bookingId: booking.id, recordedByPersonId: staff.id };
    await expect(checkInBooking(db, seat)).resolves.toMatchObject({ ok: true });
    const [earlierLife] = await db
      .select({ seq: bookingArrivalEvents.seq, occurredAt: bookingArrivalEvents.occurredAt })
      .from(bookingArrivalEvents)
      .where(eq(bookingArrivalEvents.bookingId, booking.id));
    if (!earlierLife) throw new Error("the check-in left no trail");
    await db
      .update(bookings)
      .set({ arrivalTrailAfterSeq: earlierLife.seq })
      .where(eq(bookings.id, booking.id));

    const older = new Date(earlierLife.occurredAt.getTime() - 30 * MINUTE);
    await expect(
      checkInBooking(db, { ...seat, ...queued({ occurredAt: older }) }),
    ).resolves.toEqual({ ok: false, reason: "newer_event_exists" });
    const newer = new Date(earlierLife.occurredAt.getTime() + MINUTE);
    await expect(
      checkInBooking(db, {
        ...seat,
        ...queued({ occurredAt: newer }),
        now: new Date(newer.getTime() + MINUTE),
      }),
    ).resolves.toEqual({ ok: true, bookingId: booking.id, personName: expect.any(String) });
  });

  it("refuses a tap about another departure in the words its door uses", async () => {
    const { db, shop, staff, booking } = await readySeat();
    const seat = {
      shopId: shop.id,
      bookingId: booking.id,
      recordedByPersonId: staff.id,
      expectedTripId: crypto.randomUUID(),
    };
    for (const act of [checkInBooking, undoCheckInBooking]) {
      await expect(act(db, seat)).resolves.toEqual({ ok: false, reason: "not_found" });
      await expect(act(db, { ...seat, ...queued() })).resolves.toEqual({
        ok: false,
        reason: "snapshot_invalid",
      });
    }
  });

  /**
   * Two devices, one seat. The desk's own undo is recorded live at 09:00; a
   * tablet that has been out of signal since 08:00 syncs an arrival stamped
   * 08:30. The older statement loses.
   */
  it("refuses a queued arrival older than the statement already standing", async () => {
    const { db, shop, staff, booking } = await readySeat();
    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      undoCheckInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
      }),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...queued({ occurredAt: new Date(nowDate().getTime() - 2 * HOUR) }),
      }),
    ).resolves.toMatchObject({ ok: false, reason: "newer_event_exists" });

    const [saved] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
    expect(saved?.status).toBe("booked");
  });

  /**
   * The compare-and-set, reproduced at the counter (ADR
   * 20260815-an-offline-retraction-names-its-target).
   *
   * The tablet's own arrival is synced. The desk then undoes it and checks the
   * diver back in, because they were standing there. The tablet, still holding
   * the copy it had, queues an undo of *its own* arrival. Its timestamp beats
   * the desk's — a retraction is stamped at tap time — so the plain
   * newest-wins comparison lets it through. The compare-and-set does not: the
   * arrival it names is no longer the statement standing.
   */
  it("refuses an undo whose arrival is no longer the statement standing", async () => {
    const { db, shop, staff, booking } = await readySeat();
    const arrival = queued({ occurredAt: new Date(nowDate().getTime() - 3 * HOUR) });
    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...arrival,
      }),
    ).resolves.toMatchObject({ ok: true });

    // The desk, live, with the diver in front of them.
    await expect(
      undoCheckInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        now: new Date(nowDate().getTime() - 2 * HOUR),
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        now: new Date(nowDate().getTime() - 2 * HOUR),
      }),
    ).resolves.toMatchObject({ ok: true });

    const outcome = await undoCheckInBooking(db, {
      shopId: shop.id,
      bookingId: booking.id,
      recordedByPersonId: staff.id,
      ...queued({ occurredAt: new Date(nowDate().getTime() - MINUTE) }),
      retractsClientEventId: arrival.clientEventId,
    });
    expect(outcome).toEqual({ ok: false, reason: "retraction_superseded" });

    // The desk's sighting stands. The diver is still checked in.
    expect(
      await standingArrivalStatus(db, {
        shopId: shop.id,
        tripId: booking.tripId,
        bookingId: booking.id,
      }),
    ).toBe("arrived");
  });

  it("applies an undo that still names the statement standing", async () => {
    const { db, shop, staff, booking } = await readySeat();
    const arrival = queued({ occurredAt: new Date(nowDate().getTime() - 3 * HOUR) });
    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...arrival,
      }),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      undoCheckInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...queued({ occurredAt: new Date(nowDate().getTime() - MINUTE) }),
        retractsClientEventId: arrival.clientEventId,
      }),
    ).resolves.toMatchObject({ ok: true });

    const [saved] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
    expect(saved?.status).toBe("booked");
  });

  /**
   * An undo that names nothing keeps the pre-change path, exactly as roll
   * call's does: it was queued by a build that predates the field, on a phone
   * in a dry bag, and refusing it would discard a correction a staffer really
   * made.
   */
  it("still applies an undo that names no arrival", async () => {
    const { db, shop, staff, booking } = await readySeat();
    const tapped = queued({ occurredAt: new Date(nowDate().getTime() - 3 * HOUR) });
    const undone = queued({ occurredAt: new Date(nowDate().getTime() - MINUTE) });
    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...tapped,
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      undoCheckInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...undone,
      }),
    ).resolves.toMatchObject({ ok: true });
    const trail = await db
      .select()
      .from(bookingArrivalEvents)
      .where(eq(bookingArrivalEvents.bookingId, booking.id))
      .orderBy(bookingArrivalEvents.seq);
    expect(trail).toMatchObject([
      { status: "arrived", ...tapped },
      { status: "cleared", ...undone },
    ]);
  });

  /** A queued tap from a device signed into another shop reaches nothing here. */
  it("refuses a queued arrival scoped to another tenant", async () => {
    const { db, booking } = await readySeat();
    await expect(
      checkInBooking(db, {
        shopId: "00000000-0000-4000-8000-000000000000",
        bookingId: booking.id,
        recordedByPersonId: "00000000-0000-4000-8000-000000000000",
        ...queued(),
      }),
    ).resolves.toEqual({ ok: false, reason: "staff_not_found" });
  });

  /**
   * Every tap leaves a row, live ones included — the fact the two orderings
   * above have nothing to compare against without.
   */
  it("records a live check-in in the same trail, marked live, with no device evidence", async () => {
    const { db, shop, staff, booking } = await readySeat();
    const { clientEventId, offlineSnapshotSavedAt } = queued();
    await checkInBooking(db, {
      shopId: shop.id,
      bookingId: booking.id,
      recordedByPersonId: staff.id,
      clientEventId,
      offlineSnapshotSavedAt,
    });
    await undoCheckInBooking(db, {
      shopId: shop.id,
      bookingId: booking.id,
      recordedByPersonId: staff.id,
      clientEventId,
      offlineSnapshotSavedAt,
    });
    const trail = await db
      .select()
      .from(bookingArrivalEvents)
      .where(eq(bookingArrivalEvents.bookingId, booking.id))
      .orderBy(bookingArrivalEvents.seq);
    expect(trail.map((row) => row.status)).toEqual(["arrived", "cleared"]);
    for (const row of trail)
      expect(row).toMatchObject({
        source: "live",
        clientEventId: null,
        offlineSnapshotSavedAt: null,
      });
  });

  /**
   * **The ordinary bad morning**: somebody is checked in at the desk with no
   * signal, and cancels before the tablet finds a bar. Readiness is not the
   * only thing that can refuse a queued arrival, and this is the refusal a
   * shop meets most often.
   */
  it("refuses a queued arrival for a seat canceled while the device was dark", async () => {
    const { db, shop, staff, booking } = await readySeat();
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, booking.id));

    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...queued(),
      }),
    ).resolves.toEqual({ ok: false, reason: "not_bookable" });

    const trail = await db
      .select()
      .from(bookingArrivalEvents)
      .where(eq(bookingArrivalEvents.bookingId, booking.id));
    expect(trail).toHaveLength(0);
  });

  /**
   * **The ADR's sailed-departure decision, pinned.**
   * (`20260907-the-counter-survives-offline`, Consequences.) `checkInBooking`
   * asks only whether the trip is still `scheduled` — the same question it
   * asks a staffer at the desk — so a tap made before the boat left applies
   * when the batch lands after it. Checking somebody in once the boat has gone
   * is meaningless rather than dangerous: it closes an arrival queue and says
   * nothing about who is aboard. A test rather than a paragraph, because the
   * obvious "fix" is a second time gate the live counter does not have.
   */
  it("applies a queued arrival for a departure that has already sailed", async () => {
    const { db, shop, reef, staff, booking } = await readySeat();
    await db
      .update(tripsWithDeleted)
      .set({ startsAt: new Date(nowDate().getTime() - 3 * HOUR) })
      .where(eq(tripsWithDeleted.id, reef.id));

    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...queued(),
      }),
    ).resolves.toMatchObject({ ok: true, bookingId: booking.id });

    expect(
      await standingArrivalStatus(db, {
        shopId: shop.id,
        tripId: booking.tripId,
        bookingId: booking.id,
      }),
    ).toBe("arrived");
  });

  /**
   * **Two devices greeting the same diver.** Distinct idempotency keys, so the
   * `client_event_id` dedup cannot see the second one; the standing `arrived`
   * row catches it instead and answers success without writing.
   *
   * That is the sentence the ADR now carries rather than the one it used to:
   * every tap that *changes the seat* writes a row, and a tap that changes
   * nothing writes nothing.
   */
  it("greets a diver once when two devices both queue an arrival for them", async () => {
    const { db, shop, staff, booking } = await readySeat();

    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...queued(),
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(
      await db
        .select()
        .from(bookingArrivalEvents)
        .where(eq(bookingArrivalEvents.bookingId, booking.id)),
    ).toHaveLength(1);

    // The second tablet's own key, minted independently — not a retry.
    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...queued(),
      }),
    ).resolves.toMatchObject({ ok: true, duplicate: true });

    const trail = await db
      .select()
      .from(bookingArrivalEvents)
      .where(eq(bookingArrivalEvents.bookingId, booking.id));
    expect(trail).toHaveLength(1);
  });

  /**
   * **Aboard outranks the desk.** A tablet that lost signal at 07:40 queues
   * "this diver never turned up"; the crew records them onto the boat at 08:50;
   * the batch syncs at 11:00. Applied, it would put a diver who is on a reef
   * back on the counter's *still to come* list and somebody would ring a phone
   * in a dry bag.
   *
   * A **read** of roll call, never a write — the invariant that no arrival
   * path can reach `roll_call_events` is untouched, and asserted below.
   */
  it("refuses an offline retraction for a diver the rail has recorded aboard", async () => {
    const { db, shop, reef, staff, booking } = await readySeat();
    // The arrival, at 07:40 on the device's own clock.
    const arrival = queued({ occurredAt: new Date(nowDate().getTime() - 40 * MINUTE) });
    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...arrival,
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      }),
    ).resolves.toMatchObject({ ok: true });

    // The retraction is newer than the arrival and names it, so it clears both
    // orderings above and reaches the one this test is about. Without the
    // boarding check it would apply.
    await expect(
      undoCheckInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        ...queued({ occurredAt: new Date(nowDate().getTime() - 20 * MINUTE) }),
        retractsClientEventId: arrival.clientEventId,
      }),
    ).resolves.toEqual({ ok: false, reason: "boarded" });

    expect(
      await standingArrivalStatus(db, {
        shopId: shop.id,
        tripId: booking.tripId,
        bookingId: booking.id,
      }),
    ).toBe("arrived");
    const arrivals = await db
      .select()
      .from(bookingArrivalEvents)
      .where(eq(bookingArrivalEvents.bookingId, booking.id));
    expect(arrivals.map((row) => row.status)).toEqual(["arrived"]);
    // The refusal read roll call and wrote nothing there.
    expect(
      await db
        .select()
        .from(rollCallEventsBothSubjects)
        .where(eq(rollCallEventsBothSubjects.bookingId, booking.id)),
    ).toHaveLength(1);
  });

  /**
   * The other half of the same rule, and the reason it is scoped to `offline`:
   * a staffer undoing a live check-in is looking at the person, so the live
   * counter keeps the power it has today even for a diver already aboard.
   */
  it("still lets a staffer at the desk undo a check-in for a boarded diver", async () => {
    const { db, shop, reef, staff, booking } = await readySeat();
    await checkInBooking(db, {
      shopId: shop.id,
      bookingId: booking.id,
      recordedByPersonId: staff.id,
    });
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.id,
      recordedByPersonId: staff.id,
      status: "boarded",
    });

    await expect(
      undoCheckInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
      }),
    ).resolves.toMatchObject({ ok: true, bookingId: booking.id });
  });
});
