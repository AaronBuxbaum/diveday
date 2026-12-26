import { and, asc, eq, inArray } from "drizzle-orm";
import { type AboardHold, aboardAtSeaBookingIds } from "@/db/boarding/aboard-at-sea";
import { seatCheckedIn, standingArrivalStatus } from "@/db/boarding/arrival-provenance";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { bookingAddress } from "@/db/bookings/booking-address";
import { revokeBookingCapabilities } from "@/db/bookings/booking-capability-lifecycle";
import { leadMayActForParty, lockPartySeats } from "@/db/bookings/held-party";
import { lockSeat, lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { releaseUnclaimedGearReservations } from "@/db/gear/gear";
import { getBookingPayment } from "@/db/money/payments";
import { recordDeskLine, recordSeatChange } from "@/db/platform/operations";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { groupHoldDue } from "@/db/trips/group-hold-lapse";
import { seatHeld, seatNotCancelled } from "@/db/trips/trips-queries";
import { hasArrived } from "@/lib/boarding/presence";
import { seatName } from "@/lib/bookings/held-seat";
import { normalizeEmailAddress } from "@/lib/messages/inbox";
import { cancellationWindowOutcome } from "@/lib/money/deposits";
import type { CancelledBy, OwedAfterCancelReason } from "@/lib/money/owed-after-cancel";
import { goesBackToCard, isCapturedPaymentStatus } from "@/lib/money/payment-source";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";
import { firstRow } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";
import { releasePackageCoverageForBooking } from "./packages";

/**
 * A staff removal's outcome. `aboard_at_sea`: the boat carried this seat or
 * may be carrying it (H-20261015-aboard-diver-removal-at, `aboardAtSeaBookingIds`), at sea or home, and
 * `hold` says which: on the water by the roll call, or never counted at the
 * dock of a sailed departure.
 */
export type CancelBookingOutcome =
  | {
      ok: true;
      booking: typeof bookings.$inferSelect & {
        previousStatus: (typeof bookings.$inferSelect)["status"];
      };
    }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "aboard_at_sea"; hold: AboardHold };

/**
 * **A staff member takes a seat off the roster.** Refused for a seat the boat
 * carried or may be carrying (H-20261015-aboard-diver-removal-at): a cancelled booking is nobody to every
 * roll-call reader, so the removal would drop a person on the water from the
 * count, and after the boat is home it would erase that they sailed. Asked
 * inside the transaction, under the trip and the seat locks the crew's
 * roll-call write takes in the same order (`lockSeat`), so a tap at
 * the rail and a removal at the desk cannot both decide against the same
 * pre-state. No override: roll-call marks correct a mistaken tap, and money
 * goes back through the order's refund.
 */
export async function cancelBooking(
  db: AppDb,
  shopId: string,
  bookingId: string,
  {
    trail,
    now = nowDate(),
  }: {
    /**
     * The staffer who took the seat off, when one did: the departure's trail
     * line is written in the same transaction (`recordSeatChange`). A diver's
     * own cancel and the wait-list sweep write their own line, or none.
     */
    trail?: { actorPersonId: string };
    now?: Date;
  } = {},
): Promise<CancelBookingOutcome> {
  const outcome = await cancelBookingRow(db, { shopId, bookingId, now, trail });
  // A diver just left the roster, which is a manifest change like any other —
  // and one that lands on shore while a captain may already be walking to the
  // boat (ADR 20260804-manifest-web-push). Published *after* the transaction
  // commits, never inside it: this fans out to a push service, and holding a
  // database transaction open across third-party HTTP is how a slow provider
  // becomes a lock-wait on the bookings table.
  if (outcome.ok) await publishManifestEvent(db, shopId, outcome.booking.tripId);
  return outcome;
}

export async function cancelBookingRow(
  db: DbExecutor,
  {
    shopId,
    bookingId,
    now,
    trail,
    expireHold = false,
  }: {
    shopId: string;
    bookingId: string;
    now: Date;
    trail?: { actorPersonId: string };
    expireHold?: boolean;
  },
): Promise<CancelBookingOutcome> {
  return db.transaction(async (tx): Promise<CancelBookingOutcome> => {
    const seat = await lockSeat(tx, { shopId, bookingId });
    if (!seat) return { ok: false, reason: "not_found" };
    const tripId = seat.departureId;
    // What the seat was before this, read under the row's lock: only a seat
    // that was `booked` becomes a diver's "your booking is canceled" email, and
    // a roster removal of a checked-in or no-show row is not one.
    const locked = await seat.seatRows(
      tx
        .select({
          status: bookings.status,
          pendingCheckoutIntentId: bookings.pendingCheckoutIntentId,
        })
        .from(bookings)
        .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId))),
    );
    const prior = firstRow(locked, "the seat under its departure's lock");
    if (expireHold) {
      const [due] = await tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(
          and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId), seatHeld, groupHoldDue(now)),
        );
      if (!due) return { ok: false, reason: "not_found" };
      const payment = await getBookingPayment(tx, shopId, bookingId);
      if (isCapturedPaymentStatus(payment?.status) || payment?.status === "waived")
        return { ok: false, reason: "not_found" };
      if (prior.pendingCheckoutIntentId) {
        const { paymentOperationIntents } = await import("@/db/schema");
        const [intent] = await tx
          .select({
            status: paymentOperationIntents.status,
            startedAt: paymentOperationIntents.startedAt,
          })
          .from(paymentOperationIntents)
          .where(
            and(
              eq(paymentOperationIntents.id, prior.pendingCheckoutIntentId),
              eq(paymentOperationIntents.shopId, shopId),
            ),
          );
        // Use the same abandoned-call fence as checkout creation. The durable
        // intent stays available for reconciliation after the process died.
        if (
          intent?.status === "started" &&
          intent.startedAt.getTime() >= now.getTime() - PAYMENT_CLAIM_STALE_AFTER_MS
        )
          return { ok: false, reason: "not_found" };
        await tx
          .update(bookings)
          .set({ pendingCheckoutIntentId: null })
          .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)));
      }
    }
    const atSea = await aboardAtSeaBookingIds(tx, { shopId, tripId, now, bookingIds: [bookingId] });
    const hold = atSea.get(bookingId);
    if (hold) return { ok: false, reason: "aboard_at_sea", hold };
    const cancelled = await tx
      .update(bookings)
      .set({
        status: "cancelled",
        groupHoldUntil: null,
        ...(expireHold ? { groupHoldExpiredAt: now } : {}),
      })
      .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
      .returning();
    const booking = {
      ...firstRow(cancelled, "the locked seat just released"),
      previousStatus: prior.status,
    };
    // Belt-and-suspenders: verifyBookingCapability already fails closed on a
    // cancelled booking, but revoking outright keeps the capability table's
    // own audit trail honest and stops relying solely on that join. Both
    // writes share this transaction so a revoke failure rolls the status
    // change back too, instead of leaving a cancelled booking whose
    // capabilities are still live.
    await revokeBookingCapabilities(tx, { shopId, bookingId, now });
    if (expireHold) {
      const { expirePendingCheckoutsForBooking } = await import("@/db/money/checkouts");
      await expirePendingCheckoutsForBooking(tx, shopId, bookingId);
    }
    // And the units the diver never collected: a cancelled booking must not
    // keep tagged gear reserved against the divers who are actually coming
    // (ADR 20260815-minimal-gear-register). Checked-out units stay — they are
    // physically with someone, and the register's overdue chase brings those home.
    await releaseUnclaimedGearReservations(tx, { shopId, bookingId });
    // And the prepaid dive this seat spent, if it spent one. Undoing a link,
    // never crediting an amount, so it cannot round, drift, or give back more
    // than it took (ADR 20260822-a-package-is-entitlements-not-money). In this
    // transaction, or a diver whose cancel stood alone would lose the dive.
    await releasePackageCoverageForBooking(tx, shopId, bookingId);
    if (prior.status !== "cancelled") {
      await listMoneyStillHeld(tx, { shopId, bookingId, by: "shop", now });
    }
    // And the crew, who read "Hugo Marsh gave up a seat." on the manifest's
    // catch-up strip. A seat leaving the roster is the change
    // most likely to land while a captain is already walking to the boat —
    // the same reason the push event below exists. No actor: this path is
    // reached by a staffer, by the diver's own link, and by the wait-list
    // sweep, and none of them hands one down. A seat the desk turned away
    // (H-20261015-who-may-turn-someone) was refused, not given up, and the strip says so; the cancel
    // keeps `turned_away_at`, so the row still knows.
    await recordDeskLine(tx, {
      shopId,
      tripId: booking.tripId,
      code: booking.turnedAwayAt === null ? "desk_seat_released" : "desk_seat_turned_away",
      bookingId: booking.id,
      subjectPersonId: booking.personId,
    });
    // A seat that was already off the roster was not removed again.
    if (trail && prior.status !== "cancelled") {
      await recordSeatChange(tx, {
        shopId,
        tripId: booking.tripId,
        actorPersonId: trail.actorPersonId,
        bookingId,
        code: "booking_removed",
      });
    }
    return { ok: true, booking };
  });
}

/** Marked with the cancel, in case the refund step never runs; `refundCancelledSeat` corrects or clears it. A forfeit is the shop's to keep, so it drops any older mark. */
async function listMoneyStillHeld(
  tx: DbExecutor,
  seat: { shopId: string; bookingId: string; by: CancelledBy; now: Date },
): Promise<void> {
  const payment = await getBookingPayment(tx, seat.shopId, seat.bookingId);
  if (!payment || !isCapturedPaymentStatus(payment.status)) return;
  const ofSeat = and(eq(bookings.id, seat.bookingId), eq(bookings.shopId, seat.shopId));
  const rows = await tx
    .select({ trip: tripsWithDeleted, turnedAwayAt: bookings.turnedAwayAt })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(ofSeat);
  const row = firstRow(rows, "the seat just canceled");
  const window = cancellationWindowOutcome(row.trip, seat.now);
  const held: Record<typeof window, OwedAfterCancelReason | null> = {
    refund: goesBackToCard(payment) ? "refund_failed" : "counter_payment",
    no_policy: "no_policy",
    forfeit: null,
  };
  const reason = row.turnedAwayAt ? "turned_away" : held[window];
  await tx
    .update(bookings)
    .set({
      cancellationRefundOwedAt: reason && seat.now,
      cancellationRefundOwedReason: reason,
      cancellationRefundOwedBy: reason && seat.by,
    })
    .where(ofSeat);
}

/**
 * **What a party lead's own cancel did to the seats they booked**.
 * `cancelled` went with the lead: unclaimed and still `booked`.
 * `stayed` did not: claimed by their own diver, or already checked in. Names
 * are the seat's own (`seatName`), the same the lead's party panel shows.
 * `ownAddress` is a cancelled seat whose own email is not the lead's: that
 * diver gets their own cancellation notice (glossary "Cancellation notice"),
 * and a seat on the lead's address, or with none, stays quiet.
 */
export type PartyCancelOutcome = {
  cancelled: Array<{ bookingId: string; seatName: string; ownAddress: boolean }>;
  stayed: Array<{ bookingId: string; seatName: string }>;
};

export type SelfCancelResult =
  | { ok: true; party?: PartyCancelOutcome }
  | {
      ok: false;
      /** already_cancelled / not_cancellable / trip_departed are distinct so a
       * caller can pick honest copy, but they must never be distinguished in
       * a *response* to the diver — same fail-closed-uniformly rule as
       * verifyBookingCapability (a booking-state oracle is still a leak). */
      reason: "not_found" | "already_cancelled" | "not_cancellable" | "trip_departed";
    };

/**
 * Cancel a diver's own booking from their readiness link. Thin, deliberately
 * stricter wrapper around `cancelBooking` for a self-service caller — the
 * staff roster path trusts a human looking at a row and can flip any status
 * straight to cancelled, but a diver acting through a bearer token gets its
 * own pre-checks `cancelBooking` itself doesn't enforce:
 *
 * - Only a plain `booked` seat the desk has not checked in is
 *   self-cancellable — not one already `cancelled`, not a `no_show`, and not
 *   one with a standing arrival, which are day-of states a diver clicking a
 *   pre-trip link should never be able to flip back.
 * - The trip must not have already started; cancelling a seat on a boat
 *   that's already left has no honest meaning (mirrors the same
 *   already-departed check the checkout-recovery scan makes, docs ADR
 *   20260726-abandoned-checkout-recovery).
 *
 * Refunding is the caller's job, same as the staff path (docs H-20260724-payment-deposit-cancellation-refund): this
 * only frees the seat, so a refund failure can never block the cancellation.
 */
export async function selfCancelBooking(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    now?: Date;
    /**
     * A party lead's unclaimed seats go with them. Both
     * diver paths, `/ready` and the reply keyword, ask for it.
     */
    withUnclaimedParty?: boolean;
  },
): Promise<SelfCancelResult> {
  const now = input.now ?? nowDate();
  return db.transaction(async (tx) => {
    if (input.withUnclaimedParty) await lockPartySeats(tx, input.shopId, input.bookingId);
    // Locks the row for the rest of this transaction — closes the gap a bare
    // read-then-write would leave open for a concurrent roll-call action to
    // check this seat in or flip it to no_show between the check below and
    // the write, which the unconditional update this replaced could then
    // blindly stomp back to cancelled (security review finding on this ADR).
    const [row] = await lockSeatRows(
      tx
        .select({
          status: bookings.status,
          tripId: bookings.tripId,
          personId: bookings.personId,
          partyLeadBookingId: bookings.partyLeadBookingId,
          identityUnconfirmedAt: bookings.identityUnconfirmedAt,
        })
        .from(bookings)
        .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId))),
    );
    if (!row) return { ok: false, reason: "not_found" };
    if (row.status === "cancelled") return { ok: false, reason: "already_cancelled" };
    if (row.status !== "booked") return { ok: false, reason: "not_cancellable" };
    // A diver the desk has checked in is a day-of state too, read from the
    // arrival trail under this lock: a pre-trip link must not
    // cancel somebody the counter is looking at.
    if (
      hasArrived(
        await standingArrivalStatus(tx, {
          shopId: input.shopId,
          tripId: row.tripId,
          bookingId: input.bookingId,
        }),
      )
    ) {
      return { ok: false, reason: "not_cancellable" };
    }

    const [trip] = await tx
      .select({ startsAt: trips.startsAt })
      .from(trips)
      .where(eq(trips.id, row.tripId))
      .limit(1);
    if (trip && hasSailed(trip.startsAt, now)) {
      return { ok: false, reason: "trip_departed" };
    }
    // Within the hour `hasSailed` allows, a boat past its time or taken out by
    // the crew with this diver counted aboard has left all the same (H-20261015-aboard-diver-removal-at).
    const atSea = await aboardAtSeaBookingIds(tx, {
      shopId: input.shopId,
      tripId: row.tripId,
      now,
      bookingIds: [input.bookingId],
    });
    if (atSea.has(input.bookingId)) return { ok: false, reason: "trip_departed" };

    await tx
      .update(bookings)
      .set({ status: "cancelled" })
      .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)));
    await releaseSelfCancelledSeat(tx, {
      shopId: input.shopId,
      bookingId: input.bookingId,
      tripId: row.tripId,
      personId: row.personId,
      now,
    });
    // Only a lead has party seats: a member's own cancel never reaches another seat.
    if (
      !input.withUnclaimedParty ||
      row.partyLeadBookingId !== null ||
      row.identityUnconfirmedAt !== null
    ) {
      return { ok: true };
    }
    const party = await cancelUnclaimedPartySeats(tx, {
      shopId: input.shopId,
      leadBookingId: input.bookingId,
      tripId: row.tripId,
      now,
    });
    return { ok: true, party };
  });
}

/**
 * Everything a self-cancelled seat lets go of, the same for the diver's own
 * seat and each party seat that goes with a lead's.
 */
async function releaseSelfCancelledSeat(
  tx: DbExecutor,
  seat: { shopId: string; bookingId: string; tripId: string; personId: string; now: Date },
) {
  // Same belt-and-suspenders revoke `cancelBooking` does for the staff path.
  await revokeBookingCapabilities(tx, { shopId: seat.shopId, bookingId: seat.bookingId });
  // Same rule as the staff cancel: un-collected units go back on the wall
  // with the seat (ADR 20260815-minimal-gear-register).
  await releaseUnclaimedGearReservations(tx, { shopId: seat.shopId, bookingId: seat.bookingId });
  await releasePackageCoverageForBooking(tx, seat.shopId, seat.bookingId);
  await listMoneyStillHeld(tx, { ...seat, by: "diver" });
  // And the same handoff line the staff cancel writes: a seat the diver gave
  // back from their own link is exactly as much news to the crew.
  await recordDeskLine(tx, {
    shopId: seat.shopId,
    tripId: seat.tripId,
    code: "desk_seat_released",
    bookingId: seat.bookingId,
    subjectPersonId: seat.personId,
  });
}

/**
 * **The one rule for which party seats a lead's cancel takes with it**: still
 * `booked` and not claimed by their own diver (and, at sea, not counted
 * aboard: H-20261015-aboard-diver-removal-at, applied beside it). `cancelUnclaimedPartySeats`
 * applies it to cancel, `previewPartyCancel` to count, and the lead's party
 * panel (`issuePartySeatClaims`) to list, so what the SMS prompt and the email
 * say can never differ from what the settle does.
 */
export function partySeatGoesWithLead(seat: {
  status: (typeof bookings.$inferSelect)["status"];
  claimedAt: Date | null;
  /** The desk has them seen (`seatCheckedIn`): a seat already checked in stays. */
  checkedIn: boolean;
}): boolean {
  return seat.status === "booked" && seat.claimedAt === null && !seat.checkedIn;
}

/**
 * How many party seats a lead's cancel would take with it, and how many it
 * would leave booked, read without changing anything. Zero and zero for a
 * booking that is not a lead (a member's own cancel never reaches another
 * seat), whose identity is held, or that has no party. The same selection as
 * `cancelUnclaimedPartySeats`: this shop, this lead, the lead's own departure,
 * not already canceled.
 */
export async function previewPartyCancel(
  db: DbExecutor,
  input: { shopId: string; leadBookingId: string; now: Date },
): Promise<{ goes: number; stays: number }> {
  const [lead] = await db
    .select({ tripId: bookings.tripId, partyLeadBookingId: bookings.partyLeadBookingId })
    .from(bookings)
    .where(leadMayActForParty(input.shopId, input.leadBookingId))
    .limit(1);
  if (!lead || lead.partyLeadBookingId !== null) return { goes: 0, stays: 0 };
  const seats = await db
    .select({
      id: bookings.id,
      status: bookings.status,
      claimedAt: bookings.claimedAt,
      checkedIn: seatCheckedIn,
    })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.partyLeadBookingId, input.leadBookingId),
        eq(bookings.tripId, lead.tripId),
        seatNotCancelled,
      ),
    );
  // A seat counted aboard a boat that has left stays, as the cancel keeps it
  // (H-20261015-aboard-diver-removal-at).
  const atSea = await aboardAtSeaBookingIds(db, {
    shopId: input.shopId,
    tripId: lead.tripId,
    now: input.now,
    bookingIds: seats.map((seat) => seat.id),
  });
  const goes = seats.filter((seat) => partySeatGoesWithLead(seat) && !atSea.has(seat.id)).length;
  return { goes, stays: seats.length - goes };
}

/**
 * **The lead's unclaimed seats go with the lead**. Inside
 * the lead's own cancel transaction, so the seats and the lead are released
 * together or not at all. Only seats whose `party_lead_booking_id` is this
 * lead in this shop are reached, each locked and re-checked: an unclaimed,
 * `booked` seat is cancelled; a claimed seat belongs to its own diver and
 * stays, as does one already checked in. A seat claimed between the confirm
 * and this lock stays too, and the lead is told it did.
 *
 * Ordered as the lead's party panel orders them (`issuePartySeatClaims`).
 */
async function cancelUnclaimedPartySeats(
  tx: DbExecutor,
  input: { shopId: string; leadBookingId: string; tripId: string; now: Date },
): Promise<PartyCancelOutcome> {
  const [lead] = await tx
    .select({ email: bookingAddress(peopleWithRemoved) })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(and(eq(bookings.id, input.leadBookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  const leadAddress = normalizeEmailAddress(lead?.email);
  const locked = await lockSeatRows(
    tx
      .select({ id: bookings.id })
      .from(bookings)
      .where(
        and(
          eq(bookings.shopId, input.shopId),
          eq(bookings.partyLeadBookingId, input.leadBookingId),
          eq(bookings.tripId, input.tripId),
          seatNotCancelled,
        ),
      )
      .orderBy(asc(bookings.id)),
  );
  // Read by a second statement, which starts after the locks were won: a
  // check-in or a claim the first one waited on is seen here.
  const seats = await tx
    .select({
      bookingId: bookings.id,
      status: bookings.status,
      claimedAt: bookings.claimedAt,
      checkedIn: seatCheckedIn,
      personId: bookings.personId,
      fullName: peopleWithRemoved.fullName,
      email: bookingAddress(peopleWithRemoved),
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      identityBookedAs: bookings.identityBookedAs,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        inArray(
          bookings.id,
          locked.map((seat) => seat.id),
        ),
      ),
    )
    .orderBy(asc(bookings.createdAt), asc(peopleWithRemoved.fullName), asc(bookings.id));
  // A party seat counted aboard a boat that has left stays, like a claimed one
  // (H-20261015-aboard-diver-removal-at).
  const atSea = await aboardAtSeaBookingIds(tx, {
    shopId: input.shopId,
    tripId: input.tripId,
    now: input.now,
    bookingIds: seats.map((seat) => seat.bookingId),
  });
  const outcome: PartyCancelOutcome = { cancelled: [], stayed: [] };
  for (const seat of seats) {
    const name = seatName(seat.fullName, seat);
    if (!partySeatGoesWithLead(seat) || atSea.has(seat.bookingId)) {
      outcome.stayed.push({ bookingId: seat.bookingId, seatName: name });
      continue;
    }
    await tx
      .update(bookings)
      .set({ status: "cancelled" })
      .where(and(eq(bookings.id, seat.bookingId), eq(bookings.shopId, input.shopId)));
    await releaseSelfCancelledSeat(tx, {
      shopId: input.shopId,
      bookingId: seat.bookingId,
      tripId: input.tripId,
      personId: seat.personId,
      now: input.now,
    });
    const seatAddress = normalizeEmailAddress(seat.email);
    outcome.cancelled.push({
      bookingId: seat.bookingId,
      seatName: name,
      ownAddress: seatAddress !== null && seatAddress !== leadAddress,
    });
  }
  return outcome;
}
