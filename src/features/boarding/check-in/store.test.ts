import { and, eq, inArray, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { standingArrivalStatus } from "@/db/boarding/arrival-provenance";
import { recordRollCall } from "@/db/boarding/manifests";
import { listTripsReadiness } from "@/db/boarding/readiness";
import {
  activityEvents,
  bookings,
  peopleWithRemoved,
  personRoles,
  priorVisits,
  userAccounts,
} from "@/db/schema/index";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { displayStoredPhone } from "@/lib/people/forgiving-fields";
import { nowDate } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { markArrived } from "@/test/arrivals";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { checkInBooking, listCheckInQueue, undoCheckInBooking } from "./store";
import { HOUR } from "./store.test-support";

const clearAnswers = emptyMedicalAnswers(RSTC_QUESTIONNAIRE);

/** The file's shared database unless a test needs one of its own. */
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

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

describe("counter check-in", () => {
  it("searches the bounded queue and keeps blocked divers out of check-in", async () => {
    const { db, shop } = await context();
    const queue = await listCheckInQueue(db, shop.id);
    expect(queue.length).toBeGreaterThan(0);
    expect(queue.every((row) => row.bookingStatus === "booked")).toBe(true);

    const searched = await listCheckInQueue(db, shop.id, { query: "Priya Sharma" });
    expect(searched).toHaveLength(1);
    expect(searched[0]?.readiness.status).toBe("blocked");
  });

  /**
   * **A check-in does not freeze readiness**, and the queue says so.
   *
   * `listTripsReadiness` excludes cancelled bookings and nothing else, so a
   * checked-in seat carries whatever readiness answers right now — and
   * between the counter and the dock it really does change: a refund lands, a
   * card is corrected, the captain moves the second tank to a deeper site. The
   * counter's own composition is built on this pair being possible
   * (`isSettledAtCounter`, `src/lib/boarding/check-in.ts`), so it is pinned here rather
   * than assumed.
   */
  it("carries a live blocker on a booking that has already checked in", async () => {
    const { db, shop } = await context();
    const [blocked] = await listCheckInQueue(db, shop.id, { query: "Priya Sharma" });
    if (!blocked) throw new Error("seeded blocked diver missing");
    expect(blocked.readiness.status).toBe("blocked");

    await markArrived(db, blocked.bookingId);

    const [afterCheckIn] = await listCheckInQueue(db, shop.id, { query: "Priya Sharma" });
    expect(afterCheckIn?.bookingStatus).toBe("booked");
    expect(afterCheckIn?.checkedIn).toBe(true);
    expect(afterCheckIn?.readiness.status).toBe("blocked");
  });

  /**
   * Two quiet facts the counter carries beside each name — never gates, and
   * both read in one batched pass over the queue rather than a query per row
   * (ADR 20260827-clearwater-surface-language, decision 9).
   */
  it("flags a diver with no usable emergency contact on file", async () => {
    const { db, shop } = await context();
    const queue = await listCheckInQueue(db, shop.id);
    const [subject] = queue;
    if (!subject) throw new Error("seeded queue empty");

    // A contact is only usable if the crew can dial it — a name with no number
    // reads as "on file" and is unreachable in an incident, so it counts as
    // missing (the same test Today's Contact rows apply).
    await db
      .update(peopleWithRemoved)
      .set({ emergencyContactName: "Ada Petrov", emergencyContactPhone: null })
      .where(eq(peopleWithRemoved.id, subject.personId));
    const nameOnly = await listCheckInQueue(db, shop.id, { query: subject.personName });
    expect(nameOnly[0]?.missingEmergencyContact).toBe(true);

    await db
      .update(peopleWithRemoved)
      .set({ emergencyContactName: "Ada Petrov", emergencyContactPhone: "+1 305 555 0142" })
      .where(eq(peopleWithRemoved.id, subject.personId));
    const reachable = await listCheckInQueue(db, shop.id, { query: subject.personName });
    expect(reachable[0]?.missingEmergencyContact).toBe(false);
  });

  it("greets a first visit, and never greets a regular whose history was imported", async () => {
    const { db, shop } = await context();
    const queue = await listCheckInQueue(db, shop.id);
    const [subject] = queue;
    if (!subject) throw new Error("seeded queue empty");

    // Nothing but this seat that counts: their first visit. Cancelled seats
    // are not visits — the same exclusion `src/features/after-the-dive/recap/store.ts` applies.
    await db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(and(eq(bookings.personId, subject.personId), ne(bookings.id, subject.bookingId)));
    const first = await listCheckInQueue(db, shop.id, { query: subject.personName });
    expect(first[0]?.firstVisit).toBe(true);

    // **The failure this reader exists to prevent.** A ten-year regular whose
    // history arrived in a migration has no DiveDay booking behind them, and
    // counting native bookings alone would welcome them as a newcomer
    // (ADR 20260725-import-prior-visits; the merged-history semantics of
    // src/features/after-the-dive/recap/store.ts).
    await db.insert(priorVisits).values({
      shopId: shop.id,
      personId: subject.personId,
      visitedOn: "2019-06-04",
      statusLabel: "Completed",
      dedupeKey: "prior-visit-completed",
      importedAt: nowDate(),
    });
    const migrated = await listCheckInQueue(db, shop.id, { query: subject.personName });
    expect(migrated[0]?.firstVisit).toBe(false);

    // A line the prior system itself marked as never having happened is not a
    // visit, and must not silently withhold the greeting either.
    await db.delete(priorVisits).where(eq(priorVisits.personId, subject.personId));
    await db.insert(priorVisits).values({
      shopId: shop.id,
      personId: subject.personId,
      visitedOn: "2019-06-04",
      statusLabel: "Cancelled",
      dedupeKey: "prior-visit-cancelled",
      importedAt: nowDate(),
    });
    const cancelledOnly = await listCheckInQueue(db, shop.id, { query: subject.personName });
    expect(cancelledOnly[0]?.firstVisit).toBe(true);
  });

  /**
   * **The constraint the first-visit count rests on.** `queueVisitHistory`
   * counts a diver's booking *rows* at or before this departure and calls a
   * lone one a first visit — which is the same thing as counting departures
   * only because `bookings_trip_person_unique` makes a second seat on one boat
   * impossible. A party is one row per person (each seat a name the organizer
   * typed, resolved to its own `people` row; ADR 20260804-seat-claim-links), so
   * a family of four on their first day is four first visits, not one diver
   * counted four times.
   *
   * The schema is easy to read the other way — one row
   * per seat riding under the organizer's id — which would make the
   * greeting vanish for exactly the party it exists for. If this constraint is
   * ever relaxed, that reading becomes correct and the reader has to count
   * distinct trips instead.
   */
  it("gives a diver at most one seat per departure, so a seat count is a departure count", async () => {
    // A database of its own, not the file's shared transaction: the second
    // seat is refused by the unique index, a violation aborts a wrapping
    // transaction, and the queue read after it would fail for that reason
    // alone (src/test/db.ts, "When NOT to use this").
    const { db, shop, reef, booking } = await context(await seededShopContext());
    await expect(
      db.insert(bookings).values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: reef.id,
        personId: booking.personId,
        status: "booked",
      }),
    ).rejects.toThrow();

    const queue = await listCheckInQueue(db, shop.id);
    const seatsPerDiverPerBoat = new Map<string, number>();
    for (const row of queue) {
      const key = `${row.tripId}:${row.personId}`;
      seatsPerDiverPerBoat.set(key, (seatsPerDiverPerBoat.get(key) ?? 0) + 1);
    }
    expect([...seatsPerDiverPerBoat.values()].filter((seats) => seats > 1)).toEqual([]);
  });

  it("narrows the queue to one departure for that departure's Trip page", async () => {
    const { db, shop, reef } = await context();
    const whole = await listCheckInQueue(db, shop.id);
    const tab = await listCheckInQueue(db, shop.id, { tripId: reef.id });
    expect(tab.length).toBeGreaterThan(0);
    expect(tab.every((row) => row.tripId === reef.id)).toBe(true);
    expect(tab.map((row) => row.bookingId)).toEqual(
      whole.filter((row) => row.tripId === reef.id).map((row) => row.bookingId),
    );
  });

  it("rechecks readiness, records a successful check-in, and is idempotent", async () => {
    const { db, shop, staff, booking, personName } = await context();
    const issued = await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: booking.id,
    });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    await completeWaiver(db, issued.key, {
      signerName: personName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });

    const outcome = await checkInBooking(db, {
      shopId: shop.id,
      bookingId: booking.id,
      recordedByPersonId: staff.id,
    });
    expect(outcome).toMatchObject({ ok: true, bookingId: booking.id });

    expect(
      await standingArrivalStatus(db, {
        shopId: shop.id,
        tripId: booking.tripId,
        bookingId: booking.id,
      }),
    ).toBe("arrived");

    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
      }),
    ).resolves.toMatchObject({ ok: true, duplicate: true });
  });

  it("clears a running-late statement when the diver checks in (J3)", async () => {
    const { db, shop, reef, staff, booking, personName } = await context();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    await completeWaiver(db, issued.key, {
      signerName: personName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });
    const said = new Date(reef.startsAt.getTime() - HOUR);
    await db.update(bookings).set({ runningLateAt: said }).where(eq(bookings.id, booking.id));
    const before = await listCheckInQueue(db, shop.id, { tripId: reef.id });
    expect(before.find((row) => row.bookingId === booking.id)?.runningLateAt).toEqual(said);

    const outcome = await checkInBooking(db, {
      shopId: shop.id,
      bookingId: booking.id,
      recordedByPersonId: staff.id,
    });
    expect(outcome).toMatchObject({ ok: true });
    const [saved] = await db
      .select({ at: bookings.runningLateAt })
      .from(bookings)
      .where(eq(bookings.id, booking.id));
    expect(saved?.at).toBeNull();
    // An undo puts the seat back to arriving, not back to "running late".
    await undoCheckInBooking(db, {
      shopId: shop.id,
      bookingId: booking.id,
      recordedByPersonId: staff.id,
    });
    const after = await listCheckInQueue(db, shop.id, { tripId: reef.id });
    expect(after.find((row) => row.bookingId === booking.id)?.runningLateAt).toBeNull();
  });

  it("shows a diver as boarded once roll call records them, independent of counter check-in (task 149)", async () => {
    // Check-in and boarding are two different questions — arrived vs.
    // aboard. The check-in queue's own description promises this split.
    const { db, shop, reef, staff, booking, personName } = await context();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    await completeWaiver(db, issued.key, {
      signerName: personName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });

    const beforeBoarding = await listCheckInQueue(db, shop.id, { query: personName });
    expect(beforeBoarding[0]?.boarded).toBe(false);

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      }),
    ).resolves.toMatchObject({ ok: true });

    const afterBoarding = await listCheckInQueue(db, shop.id, { query: personName });
    // Boarded on the manifest, but never checked in at the counter — the two
    // states stay independent rather than one implying the other.
    expect(afterBoarding[0]?.boarded).toBe(true);
    expect(afterBoarding[0]?.bookingStatus).toBe("booked");
    // The wider question the no-show door is drawn on agrees with the badge
    // here, because a dock boarding satisfies both.
    expect(afterBoarding[0]?.onTheWater).toBe("boarded");
  });

  /**
   * **The queue row that decides whether "Did not dive?" is drawn**.
   *
   * The badge above is the dock, and it is right to be: it says the crew
   * counted this diver onto the boat. The gate asks a wider question, and for
   * one slice it was handed the badge's narrower answer — so the counter drew
   * the door over a diver the crew had recorded as not back aboard after a
   * dive, and the writer then refused the tap. No seat was ever lost; the app
   * spent two taps inviting the desk to write off a missing person.
   *
   * No waiver on this seat, deliberately: readiness gates the boarded tap at
   * the dock and nothing else, so the after-dive result is recordable here.
   */
  it("tells the no-show door a diver missing after a dive is on the water", async () => {
    const { db, shop, reef, staff, booking, personName } = await context();

    const before = await listCheckInQueue(db, shop.id, { query: personName });
    expect(before[0]?.onTheWater).toBeNull();

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
        checkpoint: "after_dive_1",
      }),
    ).resolves.toMatchObject({ ok: true });

    const after = await listCheckInQueue(db, shop.id, { query: personName });
    expect(after[0]?.onTheWater).toBe("missing_after_dive");
    // The dock badge stays false, which is the point of keeping them apart:
    // this diver has no departure result at all.
    expect(after[0]?.boarded).toBe(false);
  });

  /**
   * And the dock's own `not_boarded` leaves the door open, because there the
   * word means "never left the dock" — the ordinary walk-away the counter
   * exists to record. A row that read `not_boarded` without its checkpoint
   * would close the door on every one of them.
   */
  it("leaves the no-show door open for a diver the crew marked ashore at the dock", async () => {
    const { db, shop, reef, staff, booking, personName } = await context();

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
      }),
    ).resolves.toMatchObject({ ok: true });

    const queue = await listCheckInQueue(db, shop.id, { query: personName });
    expect(queue[0]?.onTheWater).toBeNull();
  });

  it("refuses a cross-tenant booking or non-staff actor", async () => {
    const { db, booking } = await context();
    await expect(
      checkInBooking(db, {
        shopId: "00000000-0000-4000-8000-000000000000",
        bookingId: booking.id,
        recordedByPersonId: "00000000-0000-4000-8000-000000000000",
      }),
    ).resolves.toEqual({ ok: false, reason: "staff_not_found" });
  });

  it("refuses to check in a booking that is not ready, carrying the trip id for the guest-row link", async () => {
    const { db, shop, staff, booking } = await context();
    const outcome = await checkInBooking(db, {
      shopId: shop.id,
      bookingId: booking.id,
      recordedByPersonId: staff.id,
    });
    // The staff `not_ready` notice links straight to the diver's guest row
    // (checkIn.notice.notReady) — that link needs the trip id, not
    // just the refusal reason.
    expect(outcome).toMatchObject({ ok: false, reason: "not_ready", tripId: booking.tripId });
  });

  it("undoes a check-in with its own trail event, idempotently, and only for live staff", async () => {
    const { db, shop, staff, booking, personName } = await context();
    /**
     * How many lines this seat already carries, read before the acts below.
     *
     * A **delta**, not an absolute count: this is the seeded shop's busiest
     * seat — the first booking on today's reef boat — and the demo's own desk
     * trail writes against it (`seed/desk-trail.ts`, `seed/diver-trail.ts`).
     * Asserting `toHaveLength(2)` made this test a tripwire on how much history
     * the demo happens to carry, which is not what it is about: what it pins is
     * that a check-in and its correction are *two* events, and that a refused
     * undo adds none.
     */
    const trailCount = async () =>
      (await db.select().from(activityEvents).where(eq(activityEvents.bookingId, booking.id)))
        .length;
    const before = await trailCount();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    await completeWaiver(db, issued.key, {
      signerName: personName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });
    await expect(
      checkInBooking(db, { shopId: shop.id, bookingId: booking.id, recordedByPersonId: staff.id }),
    ).resolves.toMatchObject({ ok: true });

    const undone = await undoCheckInBooking(db, {
      shopId: shop.id,
      bookingId: booking.id,
      recordedByPersonId: staff.id,
    });
    expect(undone).toMatchObject({ ok: true, bookingId: booking.id });

    const [saved] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
    expect(saved?.status).toBe("booked");

    // The correction is its own event — the trail keeps both taps, never
    // deletes one (design principle 7's re-tap contract).
    expect(await trailCount()).toBe(before + 2);

    // A double-tap (a second device, a stale tab) finds the work already done.
    await expect(
      undoCheckInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
      }),
    ).resolves.toMatchObject({ ok: true, duplicate: true });

    // Same defence-in-depth gate as the check-in writer: a non-staff actor is
    // refused and the trail stays exactly as it was.
    await expect(
      undoCheckInBooking(db, {
        shopId: "00000000-0000-4000-8000-000000000000",
        bookingId: booking.id,
        recordedByPersonId: "00000000-0000-4000-8000-000000000000",
      }),
    ).resolves.toEqual({ ok: false, reason: "staff_not_found" });
    expect(await trailCount()).toBe(before + 2);
  });

  it("refuses to undo a booking that is canceled rather than checked in", async () => {
    const { db, shop, staff, booking } = await context();
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, booking.id));
    await expect(
      undoCheckInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
      }),
    ).resolves.toEqual({ ok: false, reason: "not_checked_in" });
    const [saved] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
    expect(saved?.status).toBe("cancelled");
  });

  it("queries readiness for multiple trips at once using listTripsReadiness", async () => {
    const { db, shop, reef } = await context();
    const results = await listTripsReadiness(db, shop.id, [reef.id]);
    expect(results).toBeDefined();
    expect(results.length).toBeGreaterThan(0);
    expect(results.find((r) => r.booking.tripId === reef.id)).toBeDefined();
  });
});

/**
 * **The counter's two halves must answer the same query.** The page decides who
 * is "already on today's list" from the rows `listCheckInQueue` returned, so a
 * search shape one of these two can answer and the other cannot does not merely
 * find nothing — it files a diver who is booked today under the heading for
 * divers who are not, beside a button offering to seat them again.
 *
 * That is what a phone number did: the queue matched name and
 * email only, the other lookup matched `people.phone` raw, and the page printed
 * a grouped reading of it that matched neither.
 */
describe("searching the counter by phone", () => {
  const typed = "305-555-0653";
  const stored = "+13055550653";
  /** What every staff surface prints for that row. */
  const onScreen = "+1 305 555 0653";

  it("finds the booked diver however the number is typed", async () => {
    const { db, shop, booking, personName } = await context();
    await db
      .update(peopleWithRemoved)
      .set({ phone: stored })
      .where(eq(peopleWithRemoved.id, booking.personId));
    expect(displayStoredPhone(stored)).toBe(onScreen);

    for (const query of [onScreen, typed, stored]) {
      const queue = await listCheckInQueue(db, shop.id, { query });
      expect(queue.map((row) => row.personName)).toContain(personName);
    }
  });
});

/**
 * Security review of the live-roles work, following 40d0a09's fix to the three
 * roll-call writers in `src/db/boarding/manifests/`. This writer authorized its
 * recorder with the same hand-rolled `person_roles` join — `people.id` /
 * `people.shopId` / `person_roles.role`, here against a local copy of
 * `STAFF_ROLES` — and checked neither `people.deleted_at` nor
 * `user_accounts.status`. So the two cases `loadActiveStaffRoles` exists for
 * both got through:
 *
 * - a **deleted** person, because `deleteDiver` sets `people.deleted_at` and
 *   leaves every role row exactly where it is;
 * - a **disabled** account, because `setStaffAccountStatus` revokes sign-in and
 *   leaves `person_roles` entirely intact — a suspended employee keeps every
 *   role row they had.
 *
 * Both checked a real booking in and signed the `activity_events`
 * trail with their name. Each test below therefore asserts the refusal *and*
 * that the booking never moved and the trail stayed empty: a refusal that still
 * wrote the row would be no fix at all, because the trail is what a shop reads
 * back to reconstruct who did what at the counter.
 *
 * The refusal stays the writer's existing `staff_not_found` — `checkInAction`
 * already redirects any refusal to `?notice=<reason>`, so the vocabulary is a
 * notice key that is already worded.
 */
describe("the counter check-in recorder must be live staff (defense in depth)", () => {
  /** A booking readiness has already cleared, so only the staff gate is left. */
  async function readyContext() {
    const base = await context();
    const issued = await issueWaiverRequest(base.db, {
      shopId: base.shop.id,
      bookingId: base.booking.id,
    });
    if (!issued.ok) throw new Error("expected a waiver link");
    await completeWaiver(base.db, issued.key, {
      signerName: base.personName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });
    /**
     * The lines this seat already carries, recorded once so the assertions
     * below can speak about what *these calls* wrote.
     *
     * This is the seeded shop's busiest seat — the first booking on today's
     * reef boat — and the demo writes real desk history against it
     * (`seed/desk-trail.ts`, `seed/diver-trail.ts`). Asserting an empty trail
     * outright made these tests a tripwire on how much history the demo happens
     * to carry, which is not what they are about: what they pin is that a
     * refused check-in writes **nothing**, and a permitted one writes exactly
     * one line.
     */
    const before = new Set(
      (
        await base.db
          .select({ id: activityEvents.id })
          .from(activityEvents)
          .where(eq(activityEvents.bookingId, base.booking.id))
      ).map((row) => row.id),
    );
    return { ...base, before };
  }

  async function trailFor(
    db: Awaited<ReturnType<typeof context>>["db"],
    bookingId: string,
    before: Set<string>,
  ) {
    const rows = await db
      .select()
      .from(activityEvents)
      .where(eq(activityEvents.bookingId, bookingId));
    return rows.filter((row) => !before.has(row.id));
  }

  async function statusOf(db: Awaited<ReturnType<typeof context>>["db"], bookingId: string) {
    const [row] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    return row?.status;
  }

  it("refuses a deleted person, and checks nobody in", async () => {
    const { db, shop, staff, booking, before } = await readyContext();
    // `deleteDiver`'s soft delete, which touches nothing but this column — the
    // staff roles that authorized them are all still sitting there.
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, staff.id));

    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
      }),
    ).resolves.toEqual({ ok: false, reason: "staff_not_found" });

    expect(await statusOf(db, booking.id)).toBe("booked");
    expect(await trailFor(db, booking.id, before)).toEqual([]);
  });

  it("refuses a disabled account still holding a stale role row, and checks nobody in", async () => {
    const { db, shop, staff, booking, before } = await readyContext();
    // Access revoked, roster row intact — what `setStaffAccountStatus` leaves
    // behind. Sign-in already refuses this account; until now the writer did not.
    await db
      .update(userAccounts)
      .set({ status: "disabled" })
      .where(eq(userAccounts.personId, staff.id));
    // The stale role row is the whole point of the case, so prove it is there.
    expect(
      await db.select().from(personRoles).where(eq(personRoles.personId, staff.id)),
    ).not.toEqual([]);

    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
      }),
    ).resolves.toEqual({ ok: false, reason: "staff_not_found" });

    expect(await statusOf(db, booking.id)).toBe("booked");
    expect(await trailFor(db, booking.id, before)).toEqual([]);
  });

  it("still lets live staff check in, and still refuses one demoted to diver", async () => {
    const { db, shop, staff, booking, before } = await readyContext();
    // The control for both refusals above: same shop, same booking, same call —
    // only the recorder's standing differs.
    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
      }),
    ).resolves.toMatchObject({ ok: true, bookingId: booking.id });
    expect(
      await standingArrivalStatus(db, {
        shopId: shop.id,
        tripId: booking.tripId,
        bookingId: booking.id,
      }),
    ).toBe("arrived");
    expect(await trailFor(db, booking.id, before)).toMatchObject([{ actorPersonId: staff.id }]);

    // Demotion is the case the hand-rolled join did catch, and the rewrite must
    // keep catching it: every staff role gone, a `diver` row left. The gate runs
    // before the already-checked-in short-circuit, so the answer is the refusal
    // rather than the cheerful `duplicate` a second tap would otherwise get.
    await db
      .delete(personRoles)
      .where(and(eq(personRoles.personId, staff.id), inArray(personRoles.role, [...STAFF_ROLES])));
    await db.insert(personRoles).values({ personId: staff.id, role: "diver" });

    await expect(
      checkInBooking(db, {
        shopId: shop.id,
        bookingId: booking.id,
        recordedByPersonId: staff.id,
      }),
    ).resolves.toEqual({ ok: false, reason: "staff_not_found" });
    // Still just the one entry the live staff member wrote.
    expect(await trailFor(db, booking.id, before)).toHaveLength(1);
  });
});
