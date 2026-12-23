import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { listAvailableGearUnits, reserveGearUnit } from "@/db/gear/gear";
import {
  bookings,
  rollCallEventsBothSubjects,
  shops,
  tripAssignments,
  tripsWithDeleted,
} from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { createTrip, getTripRoster } from "@/db/trips/trips";
import { serializeManifests } from "@/lib/boarding/offline-manifests";
import { tripReservationWindow } from "@/lib/gear/gear";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { calledOffColumns } from "@/test/called-off";
import { manifestContext } from "@/test/substrate-fixtures/db/manifests-test-fixtures";
import {
  departureRollCallTakenTripIds,
  getTripManifest,
  getTripManifests,
  listDepartureBoardedBookingIds,
  recordCrewRollCall,
  recordRollCall,
} from "./manifests";
import { crewSubject } from "./roll-call-subject";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

/**
 * **A crew member printed aboard two hulls**.
 *
 * The state is real and reachable: `moveTrip` slides a departure's window
 * without reading `trip_assignments`, the About form writes the times with no
 * crew read at all, and reinstating a called-off departure brings back a roster
 * that was re-crewed while it was cancelled. The clash is named on
 * the Crew panel and in the staffing week; the manifest is the last reader
 * still silent, and it is where the consequence lands. Boat B sails with a
 * sheet naming somebody who is on boat A, B's crew roll call reads them as
 * unaccounted for, the row gives no reason, and B's crew spend the one minute
 * that matters looking for a person who was never coming.
 */
describe("the manifest names a crew member rostered on two overlapping boats", () => {
  /** A second departure, on `reef`'s own hours, with the same person aboard. */
  async function twinDeparture(
    db: Awaited<ReturnType<typeof manifestContext>>["db"],
    shopId: string,
    reef: { startsAt: Date; endsAt: Date },
    personId: string,
    title: string,
    shift = 0,
  ) {
    const trip = await createTrip(db, {
      shopId,
      title,
      startsAt: new Date(reef.startsAt.getTime() + shift),
      endsAt: new Date(reef.endsAt.getTime() + shift),
      capacity: 6,
    });
    if (!trip) throw new Error(`${title} not created`);
    await db
      .insert(tripAssignments)
      .values({ shopId: shopId, tripId: trip.id, personId, tripRole: "divemaster" })
      .onConflictDoNothing();
    return trip;
  }

  /** The dock copy, serialized exactly as `saveOfflineManifest` does. */
  function dockCopy(
    manifest: NonNullable<Awaited<ReturnType<typeof getTripManifest>>>,
    shop: Parameters<typeof serializeManifests>[0]["shop"],
  ) {
    return serializeManifests({
      manifests: [manifest],
      shop,
      resolveBlockerText: (blocker) => blocker.code,
    }).manifests[0];
  }

  it("names the other departure on that person's row", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id, tripRole: "divemaster" })
      .onConflictDoNothing();
    await twinDeparture(db, shop.id, reef, staff.id, "The other boat, same hours");

    const manifest = await getTripManifest(db, shop.id, reef.id);
    const member = manifest?.crew.find((crew) => crew.id === staff.id);
    expect(member?.clashes).toEqual([
      { tripId: expect.any(String), title: "The other boat, same hours" },
    ]);
  });

  it("says nothing about the ordinary double shift", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id, tripRole: "divemaster" })
      .onConflictDoNothing();
    // Four hours after this one ties up. A morning two-tank and an afternoon
    // single is how a shop runs a Saturday, and calling that a clash is the
    // saturation failure.
    const day = reef.endsAt.getTime() - reef.startsAt.getTime();
    await twinDeparture(db, shop.id, reef, staff.id, "The afternoon single", day + 4 * 60 * 60_000);

    const manifest = await getTripManifest(db, shop.id, reef.id);
    const member = manifest?.crew.find((crew) => crew.id === staff.id);
    expect(member?.clashes ?? []).toEqual([]);
  });

  it("carries it onto the dock copy, where nobody can ring the office", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id, tripRole: "divemaster" })
      .onConflictDoNothing();
    await twinDeparture(db, shop.id, reef, staff.id, "The other boat, same hours");

    const manifest = await getTripManifest(db, shop.id, reef.id);
    if (!manifest) throw new Error("manifest missing");
    const snapshot = dockCopy(manifest, shop);
    const member = snapshot?.crew.find((crew) => crew.fullName === staff.fullName);
    expect(member?.clashDepartures).toEqual(["The other boat, same hours"]);
  });

  it("leaves the ordinary crew member's row untouched", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id, tripRole: "divemaster" })
      .onConflictDoNothing();

    const manifest = await getTripManifest(db, shop.id, reef.id);
    if (!manifest) throw new Error("manifest missing");
    const snapshot = dockCopy(manifest, shop);
    const member = snapshot?.crew.find((crew) => crew.fullName === staff.fullName);
    // Absent, not empty: a snapshot of a departure with nothing to say
    // serializes to exactly what it did before.
    expect(member && "clashDepartures" in member).toBe(false);
  });
});

/**
 * **Whether a diver has been counted aboard before this checkpoint**. A diver first tapped aboard
 * after a dive is boarding then
 * — they joined at the second site — so the roll call shows their readiness
 * the way the dock does. Only a standing `boarded` at an earlier checkpoint
 * counts; the dock itself has nothing earlier.
 */
describe("boarded at an earlier checkpoint", () => {
  it("is true after a dive for a diver boarded at the dock, false for one who was not", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    const roster = await getTripRoster(db, shop.id, reef.id);
    const [sailed, joined] = roster;
    if (!sailed || !joined) throw new Error("demo roster too small");
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: sailed.booking.id,
      recordedByPersonId: staff.id,
      status: "boarded",
      checkpoint: "departure",
      occurredAt: reef.startsAt,
    });
    const manifests = await getTripManifests(db, shop.id, reef.id);
    const at = (checkpoint: string, bookingId: string) =>
      manifests
        ?.find((manifest) => manifest.checkpoint === checkpoint)
        ?.divers.find((diver) => diver.bookingId === bookingId)?.boardedEarlier;
    expect(at("departure", sailed.booking.id)).toBe(false);
    expect(at("after_dive_1", sailed.booking.id)).toBe(true);
    expect(at("after_dive_1", joined.booking.id)).toBe(false);
  });
});

/**
 * **Whether a departure roll call was taken at all** (dive-domain review of UX
 * batch 1). A finished departure's record says "No roll call taken" only when
 * the crew recorded nothing at the dock: never because nobody boarded, and
 * never because the seats they boarded were cancelled afterwards.
 */
describe("departureRollCallTakenTripIds", () => {
  async function dockEvent(
    status: "boarded" | "not_boarded",
    checkpoint: "departure" | "after_dive_1" = "departure",
  ) {
    const { db, shop, reef, staff } = await manifestContext();
    const [first] = await getTripRoster(db, shop.id, reef.id);
    if (!first) throw new Error("demo roster too small");
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: first.booking.id,
      recordedByPersonId: staff.id,
      status,
      checkpoint,
      occurredAt: reef.startsAt,
    });
    return { db, shop, reef, bookingId: first.booking.id };
  }

  it("names nothing before the crew record anything", async () => {
    const { db, shop, reef } = await manifestContext();
    expect(await departureRollCallTakenTripIds(db, shop.id, [reef.id])).toEqual(new Set());
  });

  it("names a departure whose roster the crew all marked not boarded", async () => {
    const { db, shop, reef } = await dockEvent("not_boarded");
    expect(await departureRollCallTakenTripIds(db, shop.id, [reef.id])).toEqual(new Set([reef.id]));
  });

  it("still names it once the seat the crew boarded is cancelled", async () => {
    const { db, shop, reef, bookingId } = await dockEvent("boarded");
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, bookingId));
    expect(await listDepartureBoardedBookingIds(db, shop.id, [reef.id])).toEqual(new Set());
    expect(await departureRollCallTakenTripIds(db, shop.id, [reef.id])).toEqual(new Set([reef.id]));
  });

  it("does not count an after-dive count as a dock roll call", async () => {
    const { db, shop, reef } = await dockEvent("boarded", "after_dive_1");
    expect(await departureRollCallTakenTripIds(db, shop.id, [reef.id])).toEqual(new Set());
  });
});

/**
 * **Roll call never refuses a boat that is already counting heads**.
 * A departure can be cancelled after the
 * crew have started roll call — a plain cancel tapped at the dock, a status
 * flipped by mistake — and the writers used to refuse every further event on
 * a cancelled trip, so the count of who is aboard, and who came back up,
 * could no longer be finished. Once a trip has any roll-call event, diver or
 * crew, its writes are accepted whatever its status; a cancelled trip nobody
 * has counted on is still refused.
 */
describe("roll call on a cancelled trip that is already counting heads", () => {
  async function cancel(db: Awaited<ReturnType<typeof manifestContext>>["db"], tripId: string) {
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, tripId));
  }

  it("says so on the manifest, so the dock-rider form stays shut (#2394)", async () => {
    const { db, shop, reef } = await manifestContext();
    expect((await getTripManifest(db, shop.id, reef.id))?.trip.cancelled).toBe(false);
    await cancel(db, reef.id);
    expect((await getTripManifest(db, shop.id, reef.id))?.trip.cancelled).toBe(true);
  });

  it("keeps accepting a diver's roll call after the trip is cancelled mid-count", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const first = await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "not_boarded",
    });
    expect(first.ok).toBe(true);
    await cancel(db, reef.id);
    const after = await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "cleared",
    });
    expect(after.ok).toBe(true);
  });

  it("keeps accepting a crew member's roll call, and a diver's once only crew were counted", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id })
      .onConflictDoNothing();
    const crewFirst = await recordCrewRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      personId: staff.id,
      recordedByPersonId: staff.id,
      status: "not_boarded",
    });
    expect(crewFirst.ok).toBe(true);
    await cancel(db, reef.id);
    const crewAfter = await recordCrewRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      personId: staff.id,
      recordedByPersonId: staff.id,
      status: "cleared",
    });
    expect(crewAfter.ok).toBe(true);
    const diverAfter = await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "not_boarded",
    });
    expect(diverAfter.ok).toBe(true);
  });

  it("still refuses roll call on a cancelled trip nobody has counted on", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id })
      .onConflictDoNothing();
    await db
      .delete(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.tripId, reef.id));
    await db
      .delete(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.tripId, reef.id));
    await cancel(db, reef.id);
    expect(
      await recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
      }),
    ).toEqual({ ok: false, reason: "booking_unavailable" });
    expect(
      await recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: staff.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
      }),
    ).toEqual({ ok: false, reason: "trip_unavailable" });
  });

  it("never lets another trip's count open a cancelled one", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const other = await createTrip(db, {
      shopId: shop.id,
      title: "Counting elsewhere",
      startsAt: reef.startsAt,
      endsAt: reef.endsAt,
      capacity: 6,
    });
    if (!other) throw new Error("other trip not created");
    await db
      .delete(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.tripId, reef.id));
    await db
      .delete(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.tripId, reef.id));
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: other.id,
      ...crewSubject(staff.id),
      recordedByPersonId: staff.id,
      status: "not_boarded",
      checkpoint: "departure",
      source: "live",
      occurredAt: nowDate(),
    });
    await cancel(db, reef.id);
    expect(
      (
        await recordRollCall(db, {
          shopId: shop.id,
          tripId: reef.id,
          bookingId: booking.booking.id,
          recordedByPersonId: staff.id,
          status: "not_boarded",
        })
      ).ok,
    ).toBe(false);
  });
});

/**
 * **The rail and the prep list agree about a piece the booking already holds**
 * (H-20260916-rental-fit-describe-shop). The shop drops regulators from its catalog after one is
 * reserved to a diver: the manifest's fit line for that diver carries no
 * "no longer rented" mark, and a diver holding none still does. The rule is
 * `rentalFitLine`'s; the manifest only hands it the register's facts.
 */
describe("a dropped kind this booking already holds, on the manifest", () => {
  it("clears the mark for the holder and keeps it for everyone else", async () => {
    const { db, shop, reef } = await manifestContext();
    const before = await getTripManifest(db, shop.id, reef.id);
    const rentsRegulator = (before?.divers ?? []).filter(
      (diver) =>
        diver.rentalFit.state === "rents" &&
        diver.rentalFit.items.some((item) => item.kind === "regulator"),
    );
    const [holder, other] = rentsRegulator;
    if (!holder || !other) throw new Error("demo reef trip needs two divers renting a regulator");
    const window = tripReservationWindow(reef, shop.timezone);
    const [unit] = await listAvailableGearUnits(db, shop.id, {
      ...window,
      todayLocal: calendarDateInTimezone(nowDate(), shop.timezone),
      kind: "regulator",
    });
    if (!unit) throw new Error("demo shop has no free regulator");
    const reserved = await reserveGearUnit(db, {
      shopId: shop.id,
      gearItemId: unit.id,
      bookingId: holder.bookingId,
      tripId: reef.id,
      reservedFrom: window.from,
      reservedUntil: window.until,
      screen: { proposed: false, assignAnyway: true },
    });
    if (!reserved.ok) throw new Error(`reservation failed: ${reserved.reason}`);
    const [row] = await db
      .select({ rentalItems: shops.rentalItems })
      .from(shops)
      .where(eq(shops.id, shop.id));
    await db
      .update(shops)
      .set({ rentalItems: (row?.rentalItems ?? []).filter((item) => item !== "regulator") })
      .where(eq(shops.id, shop.id));

    const manifest = await getTripManifest(db, shop.id, reef.id);
    const regulatorOf = (bookingId: string) => {
      const fit = manifest?.divers.find((diver) => diver.bookingId === bookingId)?.rentalFit;
      return fit?.state === "rents" ? fit.items.find((item) => item.kind === "regulator") : null;
    };
    expect(regulatorOf(holder.bookingId)).toEqual({ kind: "regulator", size: null });
    expect(regulatorOf(other.bookingId)?.notOffered).toBe(true);
  });
});
