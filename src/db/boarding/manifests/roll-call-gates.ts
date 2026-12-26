import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { requireActiveStaffId } from "@/db/accounts/authz";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { keepingSeatGeneration } from "@/db/boarding/offline-generation";
import type { CLIENT_EVENT_CONFLICT } from "@/db/boarding/offline-replay";
import { newestMarkFirst } from "@/db/boarding/roll-call-order";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { allOf } from "@/db/platform/conditions";
import {
  activityEvents,
  bookings,
  crewMarks,
  includingRemoved,
  peopleWithRemoved,
  rollCallEventsBothSubjects,
  seatMarks,
  shops,
  type TripRows,
  tripsWithDeleted,
} from "@/db/schema";
import {
  type RETRACTION_SUPERSEDED,
  type RollCallCheckpoint,
  type RollCallRecord,
  rollCallNoteAllowed,
} from "@/lib/boarding/manifests";
import { verifyOfflineErasureEpoch } from "@/lib/boarding/offline-erasure-epoch";
import type { RollCallEventStatus } from "@/lib/boarding/roll-call";
import { firstRow, mustExist } from "@/lib/platform/must-exist";

export type RecordRollCallOutcome =
  | {
      ok: true;
      eventId: string;
      duplicate?: boolean;
      noteDisposition?: "discarded_erasure_cutoff" | "discarded_unverified_snapshot";
    }
  | {
      ok: false;
      notApplied?: true;
      noteDisposition?: "discarded_erasure_cutoff" | "discarded_unverified_snapshot";
      reason:
        | "booking_unavailable"
        | "staff_not_found"
        | "not_ready"
        /**
         * Boarded at departure on a seat the desk turned away and has since
         * sold: taking it back would put the boat over its capacity (layer 3
         * re-review, dde-3 #6). After-dive head counts are never refused.
         */
        | "boat_full"
        | "invalid_checkpoint"
        | "newer_event_exists"
        | "review_required"
        /**
         * The statement being retracted no longer stands — see
         * {@link causalRetractionTarget}. Spelled through
         * {@link RETRACTION_SUPERSEDED} at the two `return`s, because the
         * device reads this exact code back and reads a row down to awaiting
         * on it (`explicitResultAt`, src/lib/boarding/offline-manifests.ts).
         */
        | typeof RETRACTION_SUPERSEDED
        | typeof CLIENT_EVENT_CONFLICT
        | "snapshot_invalid";
    };

/**
 * The newest roll-call result standing at one subject and checkpoint, as the
 * state alone. Read only when a note accompanies a `boarded` or `cleared`
 * event — the one case `rollCallNoteAllowed` cannot settle from the payload —
 * so an ordinary roll call still costs exactly one insert.
 *
 * `implied` is never stored: carry-forward is derived at read time
 * (`carryForwardNotBoarded`), so a persisted `not_boarded` at an after-dive
 * checkpoint is always an explicit "did not come back". A `cleared` newest is
 * returned as *nothing standing*, which is what it means.
 */
export async function standingDiverRollCall(
  tx: Parameters<Parameters<AppDb["transaction"]>[0]>[0],
  keys: { shopId: string; tripId: string; bookingId: string; checkpoint: RollCallCheckpoint },
): Promise<Pick<RollCallRecord, "state"> | undefined> {
  const [newest] = await tx
    .select({ status: seatMarks.status })
    .from(seatMarks)
    .where(
      and(
        eq(seatMarks.shopId, keys.shopId),
        eq(seatMarks.tripId, keys.tripId),
        eq(seatMarks.bookingId, keys.bookingId),
        eq(seatMarks.checkpoint, keys.checkpoint),
      ),
    )
    .orderBy(...newestMarkFirst(seatMarks))
    .limit(1);
  return newest && newest.status !== "cleared" ? { state: newest.status } : undefined;
}

/** The crew half of {@link standingDiverRollCall}. */
export async function standingCrewRollCall(
  tx: Parameters<Parameters<AppDb["transaction"]>[0]>[0],
  keys: { shopId: string; tripId: string; personId: string; checkpoint: RollCallCheckpoint },
): Promise<Pick<RollCallRecord, "state"> | undefined> {
  const [newest] = await tx
    .select({ status: crewMarks.status })
    .from(crewMarks)
    .where(
      and(
        eq(crewMarks.shopId, keys.shopId),
        eq(crewMarks.tripId, keys.tripId),
        eq(crewMarks.crewPersonId, keys.personId),
        eq(crewMarks.checkpoint, keys.checkpoint),
      ),
    )
    .orderBy(...newestMarkFirst(crewMarks))
    .limit(1);
  return newest && newest.status !== "cleared" ? { state: newest.status } : undefined;
}

/**
 * The note this event may carry, after the domain rule. A typed sentence that
 * the rule refuses is **dropped, not written** — every surface that offers the
 * box already restricts it to the acts that take one, so anything else is a
 * hand-crafted post at the append-only safety trail.
 */
export async function acceptedRollCallNote(
  note: string | null | undefined,
  checkpoint: RollCallCheckpoint,
  status: RollCallEventStatus,
  standing: () => Promise<Pick<RollCallRecord, "state"> | undefined>,
): Promise<string | null> {
  const typed = note?.trim();
  if (!typed) return null;
  // Raising the alarm needs no read; only a retraction depends on what stands.
  const current = status === "not_boarded" ? undefined : await standing();
  return rollCallNoteAllowed(checkpoint, status, current) ? typed : null;
}

/**
 * Whether the person an offline roll-call note is about has been erased: the
 * diver on a seat (`bookingId`) or a crew member (`personId`). A merged shell
 * is marked with its survivor, so a seat still on one reads as erased too.
 * Read under the shared shop erasure fence, so a committed erasure is seen
 * whole or not at all. A subject this cannot find is treated as erased: the
 * note is the thing at stake, and dropping it is the safe way to be wrong.
 */
async function offlineNoteSubjectErased(
  tx: DbExecutor,
  shopId: string,
  subject: { bookingId: string } | { personId: string },
): Promise<boolean> {
  const [row] =
    "bookingId" in subject
      ? await tx
          .select({ anonymizedAt: peopleWithRemoved.anonymizedAt })
          .from(bookings)
          .innerJoin(
            includingRemoved(peopleWithRemoved),
            eq(peopleWithRemoved.id, bookings.personId),
          )
          .where(and(eq(bookings.id, subject.bookingId), eq(bookings.shopId, shopId)))
          .limit(1)
      : await tx
          .select({ anonymizedAt: peopleWithRemoved.anonymizedAt })
          .from(includingRemoved(peopleWithRemoved))
          .where(
            and(eq(peopleWithRemoved.id, subject.personId), eq(peopleWithRemoved.shopId, shopId)),
          )
          .limit(1);
  return !row || row.anonymizedAt !== null;
}

/** How many erasures this shop has completed: a snapshot saved before the last one is stale. */
async function erasureEpochOf(tx: DbExecutor, shopId: string): Promise<number> {
  const rows = await tx
    .select({ epoch: shops.offlineErasureEpoch })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  return firstRow(rows, "the shop whose staff sent this note").epoch;
}

/** Apply the existing offline note privacy gate without accepting a withheld observation. */
export async function withheldOfflineRollCallNoteDisposition(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    recordedByPersonId: string;
    snapshotId: string;
    token?: string;
    note?: string | null;
    bookingId?: string;
    crewPersonId?: string;
  },
): Promise<
  | { ok: false }
  | { ok: true; noteDisposition?: "discarded_erasure_cutoff" | "discarded_unverified_snapshot" }
> {
  return db.transaction(async (tx) => {
    if (!(await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId)))
      return { ok: false as const };
    if (!input.note?.trim()) return { ok: true as const };
    await lockBoardingCertificationEvidence(tx, input.shopId, "boarding");
    const issuedEpoch = verifyOfflineErasureEpoch({
      token: input.token,
      shopId: input.shopId,
      tripId: input.tripId,
      snapshotId: input.snapshotId,
    });
    if (issuedEpoch === null)
      return { ok: true as const, noteDisposition: "discarded_unverified_snapshot" as const };
    if ((await erasureEpochOf(tx, input.shopId)) !== issuedEpoch) {
      const subject = input.bookingId
        ? { bookingId: input.bookingId }
        : input.crewPersonId
          ? { personId: input.crewPersonId }
          : null;
      if (!subject || (await offlineNoteSubjectErased(tx, input.shopId, subject)))
        return { ok: true as const, noteDisposition: "discarded_erasure_cutoff" as const };
    }
    return { ok: true as const };
  });
}

/**
 * Free text queued before a completed erasure of **this** diver is never
 * inserted, even when the booking remains as the roll-call subject. Erasure
 * removes the erased person's own data only (ADR 20260802-diver-data-erasure),
 * so a stale note about anybody else is kept: an old
 * "last seen at the mooring line" on a missing diver survives an unrelated
 * erasure. The epoch is authenticated to the server-issued
 * snapshot and compared while the caller holds the shared shop erasure fence;
 * timestamps from the device are not authority.
 */
export async function gateOfflineRollCallNote(
  tx: DbExecutor,
  input: {
    source: "live" | "offline";
    note: string | null | undefined;
    shopId: string;
    tripId: string;
    subject: { bookingId: string } | { personId: string };
    snapshotId: string | null | undefined;
    token: string | null | undefined;
    mayWriteNote: boolean;
  },
): Promise<{
  note: string | null | undefined;
  noteDisposition?: "discarded_erasure_cutoff" | "discarded_unverified_snapshot";
}> {
  if (input.source !== "offline" || !input.mayWriteNote) return { note: input.note };
  const issuedEpoch = verifyOfflineErasureEpoch({
    token: input.token,
    shopId: input.shopId,
    tripId: input.tripId,
    snapshotId: input.snapshotId,
  });
  if (issuedEpoch === null) {
    return { note: null, noteDisposition: "discarded_unverified_snapshot" };
  }
  if ((await erasureEpochOf(tx, input.shopId)) === issuedEpoch) return { note: input.note };
  return (await offlineNoteSubjectErased(tx, input.shopId, input.subject))
    ? { note: null, noteDisposition: "discarded_erasure_cutoff" }
    : { note: input.note };
}

/**
 * **The crew boarded somebody the counter had written off, so the seat is
 * theirs again.**
 *
 * `markBookingNoShow` (src/features/boarding/no-show.ts) releases a seat the instant a staffer
 * confirms the diver did not come: `no_show` stops holding the seat, the
 * boat reads one seat lighter, and a walk-in can buy it. Readiness never reads
 * booking status and `getTripRoster` drops only cancelled rows, so that released
 * seat stayed boardable and the crew were looking straight at a tappable name
 *. Boarded plus sold is the boat
 * carrying capacity plus one, with both names on the manifest.
 *
 * **The rail does not refuse it.** The gate above already argues that refusing
 * to record a body on the boat corrupts the one number that says nobody was
 * left in the water, and a crew member tapping Boarded is the strongest
 * evidence this product holds about where a person is. So this write is the
 * *consequence* of the tap, never a gate in front of it: the diver goes back on
 * the expected list and the seat count goes back to counting them.
 *
 * **No capacity check, deliberately.** If the walk-in already holds the seat,
 * the manifest says when the trip's passenger limit is exceeded
 * (`summary.overCapacity`) and when passengers plus crew exceed the assigned
 * boat's total-occupant capacity (`summary.overBoatCapacity`,
 * src/lib/boarding/manifests.ts). Refusing here would leave a person aboard whom the
 * manifest does not carry, which is the worse of the two states by a distance.
 *
 * **Two halves of the head count reach here, not one.** `recordRollCall`
 * calls it for the diver trail and `recordCrewRollCall` for the crew trail,
 * because `onTheWaterByRollCall` refuses the desk from *both* and a mirror act
 * that reads only one leaves the desk-first ordering open on the other. The
 * crew half is not the exotic case: a staffer's own seat is the one readiness
 * refuses at the dock, so their crew-list result is often the only boarding
 * that can be written about them.
 *
 * **Two statements reach here, not one.** A boarding at any checkpoint, and a
 * `not_boarded` at an **after-dive** checkpoint — which does not mean "never
 * came" but "did not come back from the dive", and is therefore a diver who
 * sailed and is now the one the day is looking for. Both are the crew saying
 * the diver went to sea, so both take the release back; `missingAfterDive`
 * only picks which trail line says so. The caller applies
 * `standingResultMeansSailed`, so this and `noShowGate`'s refusal cannot
 * disagree about a diver.
 *
 * **One direction only.** A **departure** `not_boarded`, or a `cleared`, does
 * not release the seat again. Releasing a seat is the desk's act, with its own
 * gate and its own confirm tap (`noShowGate`), and a mis-tap at the rail must
 * never sell a diver's seat out from under them.
 */
export async function reclaimReleasedSeat(
  tx: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    seat: { bookingId: string; personId: string };
    recordedByPersonId: string;
    occurredAt: Date;
    /** The crew reported them not back aboard, rather than boarding them. */
    missingAfterDive: boolean;
  },
): Promise<void> {
  // The seat comes back held, exactly as `undoBookingNoShow` puts it back
  // (src/features/boarding/no-show.ts). Whether the desk saw the diver is the arrival trail's,
  // which the release never touched, so a diver the counter had checked in
  // reads as checked in again with nothing written here.
  const seat = { shopId: input.shopId, bookingId: input.seat.bookingId };
  await keepingSeatGeneration(tx, seat, () =>
    tx
      .update(bookings)
      // A seat back on the boat is not turned away (`bookings_turned_away_is_released`).
      .set({
        status: "booked",
        turnedAwayReason: null,
        turnedAwayAt: null,
      })
      .where(and(eq(bookings.id, seat.bookingId), eq(bookings.shopId, seat.shopId))),
  );

  // Both names in one read, and only on this rare branch — a roll-call tap must
  // not pay for the trail of the case it almost never hits.
  const named = await tx
    .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(
        eq(peopleWithRemoved.shopId, input.shopId),
        inArray(peopleWithRemoved.id, [input.recordedByPersonId, input.seat.personId]),
      ),
    );
  const names = new Map(named.map((row) => [row.id, row.fullName] as const));
  // The recorder was proven this shop's live staff a few lines ago, and a seat's holder is held
  // to the seat's own shop by its key.
  const actor = mustExist(names.get(input.recordedByPersonId), "the recorder of a roll-call mark");
  const diver = mustExist(names.get(input.seat.personId), "the holder of a released seat");
  await tx.insert(activityEvents).values({
    shopId: input.shopId,
    tripId: input.tripId,
    bookingId: input.seat.bookingId,
    actorPersonId: input.recordedByPersonId,
    code: input.missingAfterDive ? "booking_no_show_missing_after_dive" : "booking_no_show_boarded",
    params: { actor, diver },
    occurredAt: input.occurredAt,
  });
}

/**
 * **A "not back aboard" after a dive stops the automatic recap for the whole
 * departure**, in the same transaction as the word.
 * The recap page and the email already wait while the word stands; this is for
 * after it is corrected. A person counted back an hour later may still have
 * been an incident, and "welcome back" is not the cron's call to make then —
 * a staffer releases it from the close-out. Never written at the dock, where
 * `not_boarded` means "never left" (`src/lib/boarding/roll-call.ts`).
 */
export async function pauseRecapOnMissingAfterDive(
  tx: AppTransaction,
  input: { shopId: string; tripId: string; status: string; checkpoint: RollCallCheckpoint },
) {
  if (input.status !== "not_boarded" || input.checkpoint === "departure") return;
  await tx
    .update(tripsWithDeleted)
    .set({ recapAutoSendPaused: true })
    .where(and(eq(tripsWithDeleted.id, input.tripId), eq(tripsWithDeleted.shopId, input.shopId)));
}

/**
 * Roll call is append-only operational history. Ordinary departure boarding
 * requires the shared readiness service to prove the diver ready. A deliberate
 * physical-only observation on a held seat keeps the current blockers instead
 * of granting eligibility. After-dive checkpoints are a physical
 * head count of who is on the boat — a diver whose paperwork lapsed after the
 * boat left is still aboard and must be recordable as present.
 *
 * A boarded event on a seat the counter released takes that release back
 * (`reclaimReleasedSeat`). The physical-only exception cannot take this path:
 * released seats use their separate durable boarding-observation workflow.
 */
/**
 * **Roll call never refuses a boat that is already counting heads**
 *. A trip takes roll-call writes while it is
 * scheduled, and — whatever its status — once anybody, diver or crew, has a
 * roll-call event on it: a departure cancelled after the count began (a plain
 * cancel at the dock, a status flipped by mistake) must still be able to say
 * who is aboard and who came back. The blow-out refuses such a trip outright
 * (`setUpTripBlowout`); this is the other side of the same rule. The id is
 * bound as a value so the subqueries cannot match another trip's rows.
 *
 * An offline tap made before the cancel (`offlineOccurredAt` earlier than
 * `cancelled_at`) is taken too: the crew counted with no signal while the
 * departure was still on, and its sync must not lose that count (records
 * review 8). A live write, one made after the cancel, or any on a deleted trip, is not.
 */
export function scheduledOrCountingHeads(
  trip: TripRows,
  tripId: string,
  offlineOccurredAt: Date | null = null,
) {
  return allOf(
    isNull(trip.deletedAt),
    or(
      eq(trip.status, "scheduled"),
      offlineOccurredAt
        ? sql`${trip.cancelledAt} > ${offlineOccurredAt.toISOString()}::timestamptz`
        : undefined,
      sql`exists (select 1 from ${rollCallEventsBothSubjects} where ${rollCallEventsBothSubjects.tripId} = ${tripId})`,
    ),
  );
}
