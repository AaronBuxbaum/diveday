import { and, eq } from "drizzle-orm";
import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { bookingAddress } from "@/db/bookings/booking-address";
import type { AppDb, DbExecutor } from "@/db/client";
import { retryBookingConfirmation, sendClaimedSeatConfirmation } from "@/db/messages/notifications";
import { isTransactionExecutor } from "@/db/platform/query-helpers";
import { bookings, includingRemoved, peopleWithRemoved, waiverRecords } from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { type NotificationProvider, publicAppUrl } from "@/lib/messages/notifications";
import { errorClassToken } from "@/lib/platform/error-token";
import { log } from "@/lib/platform/log";
import { firstRow } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { joinWaiverOwed } from "./join-waiver-owed";
import type { IssueAndDeliverWaiverResult } from "./waiver-delivery";
import { issueAndDeliverWaiver } from "./waiver-issue";
import { openWaiverInThread, recordWaiverDelivery } from "./waivers";

/**
 * Send a waiver on join only when readiness says `waiver_not_sent` or `waiver_lapsed`. Idempotent: a retry
 * sees `waiver_pending`. A lead-typed minor's seat gets nothing (`deliverThreadLink`). Null when nothing sent.
 */
export async function issueWaiverOnJoin(
  db: AppDb,
  shopId: string,
  bookingId: string,
  identity: { expectedPersonId?: string; expectedTripId?: string } = {},
): Promise<IssueAndDeliverWaiverResult | null> {
  if (!(await joinWaiverOwed(db, shopId, bookingId))) return null;
  return issueAndDeliverWaiver(db, shopId, bookingId, identity);
}

/** The seat's release for the confirmation's Sign step; no link, since the confirmation's readiness link carries it. */
export type JoinSignStep = {
  waiverRecordId: string;
  personId: string;
  tripId: string;
};

/**
 * One booking, one email, one link: open the booker's release for the confirmation to carry. Null when none is
 * owed or no origin; the caller falls back to `issueWaiverOnJoin`.
 */
export async function openJoinSignStep(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  now: Date = nowDate(),
): Promise<JoinSignStep | null> {
  if (!publicAppUrl()) return null;
  const [observed] = await db
    .select({
      personId: bookings.personId,
      tripId: bookings.tripId,
      email: bookingAddress(peopleWithRemoved),
    })
    .from(bookings)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, bookings.personId),
        eq(peopleWithRemoved.shopId, bookings.shopId),
      ),
    )
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId), seatNotCancelled))
    .limit(1);
  if (!observed) return null;
  const open = async (tx: DbExecutor) => {
    if (!(await joinWaiverOwed(tx, shopId, bookingId))) return null;
    return openSignStep(tx, { shopId, bookingId, ...observed, now });
  };
  if (isTransactionExecutor(db)) return open(db);
  return withErasureCoordinatedBookingSend(
    db,
    {
      shopId,
      bookingId,
      expectedPersonId: observed.personId,
      expectedTripId: observed.tripId,
      expectedEmail: observed.email,
    },
    open,
  );
}

async function openSignStep(
  db: DbExecutor,
  input: { shopId: string; bookingId: string; personId: string; tripId: string; now?: Date },
): Promise<JoinSignStep | null> {
  const outcome = await openWaiverInThread(db, {
    shopId: input.shopId,
    bookingId: input.bookingId,
    expectedPersonId: input.personId,
    expectedTripId: input.tripId,
    actorPersonId: null,
    now: input.now,
  });
  if (!outcome.ok) return null;
  return { waiverRecordId: outcome.recordId, personId: input.personId, tripId: input.tripId };
}

/** After the confirmation: record the emailed step, or send the waiver alone on the same record. */
export async function settleJoinWaiverDelivery(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    step: JoinSignStep;
    confirmationSent: boolean;
    /** The confirmation's channel; email when both went. */
    channel?: "email" | "sms";
    /** The confirmation's provider id, so its bounce flips the waiver too (`applyProviderEmailEvent`). */
    confirmationProviderMessageId?: string;
    now?: Date;
  },
): Promise<IssueAndDeliverWaiverResult | null> {
  if (!input.confirmationSent) {
    return issueAndDeliverWaiver(db, input.shopId, input.bookingId, {
      now: input.now,
      expectedPersonId: input.step.personId,
      expectedTripId: input.step.tripId,
    });
  }
  const recordDelivery = async (tx: DbExecutor) => {
    const [record] = await tx
      .select({ id: waiverRecords.id })
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.id, input.step.waiverRecordId),
          eq(waiverRecords.shopId, input.shopId),
          eq(waiverRecords.bookingId, input.bookingId),
          eq(waiverRecords.personId, input.step.personId),
        ),
      )
      .limit(1);
    if (!record) return;
    const { channel = "email" } = input;
    await recordWaiverDelivery(tx, {
      shopId: input.shopId,
      waiverRecordId: input.step.waiverRecordId,
      channel,
      delivery: { status: "sent", providerMessageId: input.confirmationProviderMessageId },
      now: input.now,
    });
  };
  await withErasureCoordinatedBookingSend(
    db,
    {
      shopId: input.shopId,
      bookingId: input.bookingId,
      expectedPersonId: input.step.personId,
      expectedTripId: input.step.tripId,
    },
    recordDelivery,
  );
  return null;
}

/** The Sign step a re-sent confirmation carries, or null when none is owed, the seat is held, or no origin. */
async function signStepForResend(
  db: AppDb,
  shopId: string,
  bookingId: string,
): Promise<JoinSignStep | null> {
  if (!publicAppUrl()) return null;
  const readiness = await getBookingReadiness(db, shopId, bookingId);
  const owed = readiness?.blockers.some(
    (blocker) =>
      blocker.code === "waiver_not_sent" ||
      blocker.code === "waiver_lapsed" ||
      blocker.code === "waiver_runs_out" ||
      blocker.code === "waiver_pending",
  );
  if (!owed) return null;
  const seat = firstRow(
    await db
      .select({
        identityUnconfirmedAt: bookings.identityUnconfirmedAt,
        personId: bookings.personId,
        tripId: bookings.tripId,
      })
      .from(bookings)
      .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
      .limit(1),
    "the seat whose confirmation goes again",
  );
  if (seat.identityUnconfirmedAt) return null;
  return openSignStep(db, { shopId, bookingId, personId: seat.personId, tripId: seat.tripId });
}

/** Re-send a confirmation with its waiver step; the waiver's delivery shares the message id so bounces reach both. */
export async function resendConfirmationWithWaiver(
  db: AppDb,
  shopId: string,
  bookingId: string,
  provider?: NotificationProvider,
) {
  const step = await signStepForResend(db, shopId, bookingId).catch((error: unknown) => {
    log("booking.resend_waiver_link_failed", "error", {
      bookingId,
      errorCode: errorClassToken(error),
    });
    return null;
  });
  const delivery = await retryBookingConfirmation(
    db,
    shopId,
    bookingId,
    provider,
    step ?? undefined,
  );
  if (step && delivery?.status === "sent" && delivery.carriedSignStep) {
    await settleJoinWaiverDelivery(db, {
      shopId,
      bookingId,
      step,
      confirmationSent: true,
      confirmationProviderMessageId: delivery.providerMessageId,
    });
  } else if (step && delivery?.status === "sent") {
    // The mail went without the Sign step (the seat moved under it): the
    // release goes on its own rather than being recorded as emailed.
    await settleJoinWaiverDelivery(db, { shopId, bookingId, step, confirmationSent: false });
  }
  return delivery;
}

/** A claimed seat's one email: the confirmation with its Sign step, or the thread link alone when it cannot carry it. */
export async function confirmClaimedSeat(
  db: AppDb,
  shopId: string,
  bookingId: string,
): Promise<void> {
  // The confirmation goes whatever the Sign step does: it is the claimant's
  // only link.
  const step = await signStepForResend(db, shopId, bookingId).catch((error: unknown) => {
    log("seat_claim.sign_step_failed", "error", {
      bookingId,
      errorCode: errorClassToken(error),
    });
    return null;
  });
  let delivery: Awaited<ReturnType<typeof sendClaimedSeatConfirmation>> = null;
  try {
    delivery = await sendClaimedSeatConfirmation(db, shopId, bookingId, { signStep: step });
  } finally {
    if (!step) {
      await issueWaiverOnJoin(db, shopId, bookingId);
    } else {
      const sent = delivery?.status === "sent" && delivery.carriedSignStep ? delivery : null;
      await settleJoinWaiverDelivery(db, {
        shopId,
        bookingId,
        step,
        confirmationSent: sent !== null,
        confirmationProviderMessageId: sent?.providerMessageId,
      });
    }
  }
}

/** Releases owed by a confirmed held seat: `sent`, `ready` (hand over), `failed`, `not_needed`; the worst speaks for all. */
export type IdentityReleaseOutcome = "sent" | "ready" | "failed" | "not_needed";

export async function sendReleasesOnceIdentityKnown(
  db: AppDb,
  shopId: string,
  bookingIds: readonly string[],
): Promise<IdentityReleaseOutcome> {
  let outcome: IdentityReleaseOutcome = "not_needed";
  const rank: Record<IdentityReleaseOutcome, number> = {
    not_needed: 0,
    sent: 1,
    ready: 2,
    failed: 3,
  };
  // One at a time: each send reads and writes the seat's own readiness.
  for (const bookingId of bookingIds) {
    const result = await issueWaiverOnJoin(db, shopId, bookingId).catch(() => "failed" as const);
    const seat: IdentityReleaseOutcome =
      result === null
        ? "not_needed"
        : result === "failed"
          ? "failed"
          : !result.ok
            ? result.reason === "already_completed"
              ? "not_needed"
              : "failed"
            : result.delivery === "sent"
              ? "sent"
              : "ready";
    if (rank[seat] > rank[outcome]) outcome = seat;
  }
  return outcome;
}
