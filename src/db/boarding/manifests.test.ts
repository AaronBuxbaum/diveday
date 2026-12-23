import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { bookings, tripAssignments, waiverRecords } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { markBookingNoShow } from "@/features/boarding/no-show";
import { isWaiverCode } from "@/lib/boarding/blockers";
import { nowDate } from "@/lib/time/clock";
import { markArrived } from "@/test/arrivals";
import {
  clearAnswers,
  manifestContext,
} from "@/test/substrate-fixtures/db/manifests-test-fixtures";
import {
  departureRollCallForBooking,
  getTripManifest,
  listDepartureBoardedBookingIds,
  listDepartureBoardedByTrip,
  onTheWaterByRollCall,
  recordCrewRollCall,
  recordRollCall,
} from "./manifests";
import { capturedBasis } from "./manifests.test-support";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

describe("trip manifest and roll call (in-memory PGlite)", () => {
  it("derives every active booking into the manifest, including blocked divers", async () => {
    // The reef trip (manifestContext's fixture) is mostly ready these days —
    // most divers sign their waiver before the boat leaves. The night dive
    // stays universally blocked instead: none of its divers carry the Night
    // specialty the trip requires, regardless of waiver status.
    const { db, shop } = await manifestContext();
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const night = trips.find((trip) => trip.title.startsWith("Night Dive — City of Washington"));
    if (!night) throw new Error("demo night trip missing");
    const roster = await getTripRoster(db, shop.id, night.id);
    const manifest = await getTripManifest(db, shop.id, night.id);

    expect(manifest?.divers).toHaveLength(roster.length);
    expect(manifest?.summary.blocked).toBe(roster.length);
    expect(manifest?.divers.every((diver) => diver.readiness.status === "blocked")).toBe(true);
  });

  it("only records boarding after the shared readiness service clears the diver", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const issued = await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
    });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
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

    const manifest = await getTripManifest(db, shop.id, reef.id);
    const diver = manifest?.divers.find((entry) => entry.bookingId === booking.booking.id);
    expect(diver).toMatchObject({
      readiness: { status: "ready" },
      rollCall: { state: "boarded", recordedByName: staff.fullName },
    });
  });

  it("answers 'who is aboard' the same way for the counter and for the departure board", async () => {
    // One reader, two shapes. `boardedCountsByTrip` (src/features/day/today/today-reader.ts) used to
    // be a second hand-written copy of this query, and the copies had already
    // drifted: only one of them carried the cancelled-booking guard. Both
    // derive from `listDepartureBoardedByTrip` now, so a head count and a
    // per-diver badge can no longer disagree about the same booking.
    const { db, shop, reef, booking, staff } = await manifestContext();
    const issued = await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
    });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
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

    const byTrip = await listDepartureBoardedByTrip(db, shop.id, [reef.id]);
    const flat = await listDepartureBoardedBookingIds(db, shop.id, [reef.id]);
    expect(byTrip.get(reef.id)?.has(booking.booking.id)).toBe(true);
    expect(flat.has(booking.booking.id)).toBe(true);
    // The flat reader is exactly the grouped one, flattened — never its own query.
    expect(flat.size).toBe([...byTrip.values()].reduce((sum, set) => sum + set.size, 0));

    // A seat pulled after the count keeps its roll-call row. Counting it would
    // let the head count agree with `booked` while a real diver is still
    // ashore — the failure this guard exists to stop.
    await db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(eq(bookings.id, booking.booking.id));

    const afterCancel = await listDepartureBoardedByTrip(db, shop.id, [reef.id]);
    const afterCancelFlat = await listDepartureBoardedBookingIds(db, shop.id, [reef.id]);
    expect(afterCancel.get(reef.id)?.has(booking.booking.id) ?? false).toBe(false);
    expect(afterCancelFlat.has(booking.booking.id)).toBe(false);
  });

  it("drops a boarding that was undone, for both shapes of the aboard reader", async () => {
    // An observed exact-target undo removes the mistaken boarding and its
    // operational effect from both aboard readers.
    const { db, shop, reef, booking, staff } = await manifestContext();
    const issued = await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
    });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });
    const first = await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "boarded",
    });
    if (!first.ok) throw new Error("fixture mark refused");
    const shown = (await getTripManifest(db, shop.id, reef.id))?.divers.find(
      (row) => row.bookingId === booking.booking.id,
    );
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "cleared",
      ...capturedBasis(shown?.rollCallContext),
      retractsEventId: first.eventId,
    });

    const byTrip = await listDepartureBoardedByTrip(db, shop.id, [reef.id]);
    const flat = await listDepartureBoardedBookingIds(db, shop.id, [reef.id]);
    expect(byTrip.get(reef.id)?.has(booking.booking.id) ?? false).toBe(false);
    expect(flat.has(booking.booking.id)).toBe(false);
  });

  it("answers one seat's own departure result, for the diver's own page", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    expect(
      await departureRollCallForBooking(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
      }),
    ).toBeNull();

    const issued = await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
    });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "not_boarded",
    });
    expect(
      await departureRollCallForBooking(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
      }),
    ).toBe("not_boarded");

    // The newest event wins, exactly as it does for the roster readers above.
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "boarded",
    });
    expect(
      await departureRollCallForBooking(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
      }),
    ).toBe("boarded");
  });

  it("answers whether the crew put a seat on the water at any checkpoint", async () => {
    // The counter's `already_boarded` refusal reads this rather than the dock
    // alone: a diver who joined at the second site has no departure event at
    // all, and the desk must not be able to call them absent
    // (`inAfterDivePopulation`, src/features/day/today/today-reader.ts).
    const { db, shop, reef, booking, staff } = await manifestContext();
    expect(
      await onTheWaterByRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
      }),
    ).toBeNull();

    // No waiver: readiness gates boarding at the dock only, so an after-dive
    // head count takes the diver as they are.
    const boarded = await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "boarded",
      checkpoint: "after_dive_1",
    });
    expect(
      await onTheWaterByRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
      }),
    ).toBe("boarded");
    expect(
      await departureRollCallForBooking(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
      }),
    ).toBeNull();

    // A named `cleared` undo drops it back out: nothing stands anywhere then.
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "cleared",
      checkpoint: "after_dive_1",
      retractsEventId: boarded.ok ? boarded.eventId : undefined,
    });
    expect(
      await onTheWaterByRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
      }),
    ).toBeNull();
  });

  /**
   * **`not_boarded` means opposite things at the two kinds of checkpoint, and
   * this reader is the one place that difference is decided**.
   *
   * At `departure` it is "never left the dock" — the benign half, and the
   * ordinary absence the counter exists to record. At `after_dive_n` it is "did
   * not come back from the dive", which is the missing-diver row
   * (`isAccountedForAfterDive`, src/features/day/today/today-reader.ts; **sailed** in the glossary).
   * A reader that ignored the checkpoint would be wrong in the direction that
   * stops a shop doing its work: every walk-away carries a dock `not_boarded`,
   * so the desk could never release a seat again.
   */
  it("reads a not_boarded as the water only after a dive, never at the dock", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const seatId = booking.booking.id;

    // The dock's own "never left": no waiver needed, since readiness gates the
    // boarded tap and not this one.
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: seatId,
      recordedByPersonId: staff.id,
      status: "not_boarded",
    });
    expect(
      await departureRollCallForBooking(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: seatId,
      }),
    ).toBe("not_boarded");
    expect(
      await onTheWaterByRollCall(db, { shopId: shop.id, tripId: reef.id, bookingId: seatId }),
    ).toBeNull();

    // That dock result is the only row this seat has, and it stays false: the
    // trap this reader is built to avoid is composing on
    // `carryForwardNotBoarded` (src/lib/boarding/roll-call.ts), which reports the
    // carried default as a result at `after_dive_1` and would make every
    // walk-away permanently un-markable. Persisted rows only — `implied` is
    // never stored.

    // "Did not come back from dive one" is the opposite fact, and the crew can
    // record it whatever the dock said.
    const missing = await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: seatId,
      recordedByPersonId: staff.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
    });
    expect(
      await onTheWaterByRollCall(db, { shopId: shop.id, tripId: reef.id, bookingId: seatId }),
    ).toBe("missing_after_dive");

    // A `cleared` there undoes a mistake; the dock's result still does not count.
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: seatId,
      recordedByPersonId: staff.id,
      status: "cleared",
      checkpoint: "after_dive_1",
      retractsEventId: missing.ok ? missing.eventId : undefined,
    });
    expect(
      await onTheWaterByRollCall(db, { shopId: shop.id, tripId: reef.id, bookingId: seatId }),
    ).toBeNull();
  });

  /**
   * **A staffer who dives, and the half of the head count the diver table
   * cannot see**.
   *
   * On a shop where staff dive too, one person can be on `trip_assignments`
   * *and* hold a seat on the same departure. Their crew result lives in
   * the crew half of `roll_call_events`, keyed on the person rather than the booking, so a
   * reader of the diver trail alone answered "nothing stands" about a human the
   * crew half of the head count had recorded as not back aboard — and the desk
   * could mark that seat absent. Missing crew is severity 2 in this product's
   * own ranking, above a missing diver, on the grounds that the crew are the
   * people most reliably in the water.
   */
  it("reads the crew roll call for a staffer holding a seat on a trip they crew", async () => {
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

    // Nothing in either trail yet.
    expect(
      await onTheWaterByRollCall(db, { shopId: shop.id, tripId: reef.id, bookingId: seat.id }),
    ).toBeNull();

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

    expect(
      await onTheWaterByRollCall(db, { shopId: shop.id, tripId: reef.id, bookingId: seat.id }),
    ).toBe("missing_after_dive");
    // And the desk is refused on that seat, which is the whole point of the
    // second read: the refusal is what stops the release.
    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId: seat.id,
        recordedByPersonId: staff.id,
        now: reef.startsAt,
      }),
    ).toEqual({ ok: false, reason: "already_missing_after_dive" });
  });

  /**
   * The crew counterpart of the dock asymmetry: at `departure` the crew's
   * `not_boarded` means the staffer never sailed, so their own seat is an
   * ordinary absence the desk may still record.
   */
  it("leaves a crew member's seat markable when the crew mark them ashore at the dock", async () => {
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

    await expect(
      recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(
      await onTheWaterByRollCall(db, { shopId: shop.id, tripId: reef.id, bookingId: seat.id }),
    ).toBeNull();
  });

  it("carries the counter check-in status onto the manifest, independent of roll call (task 149)", async () => {
    // Counter check-in and boat roll call are two different questions —
    // arrived vs. aboard; the manifest reads arrival from the trail.
    const { db, shop, reef, booking } = await manifestContext();

    const beforeCheckIn = await getTripManifest(db, shop.id, reef.id);
    expect(
      beforeCheckIn?.divers.find((entry) => entry.bookingId === booking.booking.id)?.checkedIn,
    ).toBe(false);

    await markArrived(db, booking.booking.id);

    const afterCheckIn = await getTripManifest(db, shop.id, reef.id);
    const diver = afterCheckIn?.divers.find((entry) => entry.bookingId === booking.booking.id);
    // Checked in at the counter, but never boarded — the two states stay
    // independent rather than one implying the other.
    expect(diver?.checkedIn).toBe(true);
    expect(diver?.rollCall).toBeUndefined();
  });

  it("carries an imported waiver's medical mark onto the manifest, distinctly from a real review (ADR 20260724-import-waiver-acceptance)", async () => {
    const { db, shop, reef, booking, template } = await manifestContext();
    const now = nowDate();
    await db.insert(waiverRecords).values({
      shopId: shop.id,
      bookingId: null,
      personId: booking.person.id,
      templateId: template.id,
      templateTitle: template.title,
      templateVersion: template.version,
      templateBody: template.body,
      status: "completed",
      signedName: booking.person.fullName,
      signatureMethod: "imported",
      consentedAt: now,
      signedAt: now,
      medicalReviewRequired: false,
      completedAt: now,
      importedFromLabel: "Old Blue Reef Divers",
    });

    const manifest = await getTripManifest(db, shop.id, reef.id);
    const diver = manifest?.divers.find((entry) => entry.bookingId === booking.booking.id);
    // The manifest is the surface a crew reads for a go/no-go call — an
    // imported acceptance must be visibly distinct from a real DiveDay
    // review, never folded into the same "digital" label.
    expect(diver?.medicalWaiver).toMatchObject({ source: "imported" });
    expect(diver?.readiness.blockers.some((b) => isWaiverCode(b.code))).toBe(false);
  });

  it("allows an explicit not-boarded record but refuses to board blocked evidence", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      }),
    ).resolves.toEqual({ ok: false, reason: "not_ready" });
    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
      }),
    ).resolves.toMatchObject({ ok: true });
  });

  it("boards a diver whose readiness lapsed after departure at an after-dive head count", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    // The seed reef trip's first-booked diver has no waiver on file at all
    // (the rest have one pending, still blocked). At departure the readiness
    // gate refuses to board a blocked diver.
    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
        checkpoint: "departure",
      }),
    ).resolves.toEqual({ ok: false, reason: "not_ready" });

    // An after-dive checkpoint is a head count of bodies on the boat, so the same
    // blocked diver can be recorded present — the "everyone accounted for" count
    // must never exclude a diver who is demonstrably aboard.
    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
        checkpoint: "after_dive_1",
      }),
    ).resolves.toMatchObject({ ok: true });

    const afterDive = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    expect(
      afterDive?.divers.find((entry) => entry.bookingId === booking.booking.id)?.rollCall?.state,
    ).toBe("boarded");
  });

  it("keeps departure and after-dive head counts independent", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const issued = await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
    });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });

    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "boarded",
      checkpoint: "departure",
      occurredAt: new Date("2026-07-20T11:00:00.000Z"),
    });

    const departure = await getTripManifest(db, shop.id, reef.id, "departure");
    const afterDive = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    expect(
      departure?.divers.find((entry) => entry.bookingId === booking.booking.id)?.rollCall?.state,
    ).toBe("boarded");
    expect(
      afterDive?.divers.find((entry) => entry.bookingId === booking.booking.id)?.rollCall,
    ).toBeUndefined();
  });

  it("clears a recorded roll call back to awaiting when staff tap the status again", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const first = await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "not_boarded",
      occurredAt: new Date("2026-07-20T11:00:00.000Z"),
    });
    const marked = await getTripManifest(db, shop.id, reef.id);
    expect(
      marked?.divers.find((entry) => entry.bookingId === booking.booking.id)?.rollCall?.state,
    ).toBe("not_boarded");

    if (!first.ok) throw new Error("fixture mark refused");
    const shown = (await getTripManifest(db, shop.id, reef.id))?.divers.find(
      (row) => row.bookingId === booking.booking.id,
    );
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "cleared",
      ...capturedBasis(shown?.rollCallContext),
      retractsEventId: first.eventId,
      occurredAt: new Date("2026-07-20T11:05:00.000Z"),
    });
    const cleared = await getTripManifest(db, shop.id, reef.id);
    expect(
      cleared?.divers.find((entry) => entry.bookingId === booking.booking.id)?.rollCall,
    ).toBeUndefined();
  });

  it("defaults later checkpoints to not boarded once a diver is left off", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "not_boarded",
      checkpoint: "departure",
      occurredAt: new Date("2026-07-20T11:00:00.000Z"),
    });
    const afterDive = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    expect(
      afterDive?.divers.find((entry) => entry.bookingId === booking.booking.id)?.rollCall,
    ).toMatchObject({ state: "not_boarded", implied: true });
  });
});
