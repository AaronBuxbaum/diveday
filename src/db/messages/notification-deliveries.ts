import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb } from "@/db/client";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  notificationDeliveries,
  peopleWithRemoved,
  tripsWithDeleted,
  waiverDeliveries,
  waiverRecords,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import {
  ACTIONABLE_PROVIDER_STATUSES,
  type ProviderEmailStatus,
} from "@/lib/messages/notifications";
import { latestDeliveryOnly } from "./latest-delivery";
import { HELD_SEND_ERROR_CODES } from "./send-holds";

export type ApplyProviderEmailEventResult = "applied" | "stale" | "unknown_message";

/**
 * Files a provider-reported outcome against the message it belongs to, found
 * by the provider's own id (20260726-hosted-mailboxes-for-platform-mail).
 *
 * Two things make this deliberately forgiving. Webhook delivery is
 * at-least-once and unordered, so an older event arriving after a newer one is
 * normal and is dropped as `stale` rather than allowed to overwrite. And a
 * message id we don't recognise — a waitlist invite, which keeps no delivery
 * row, or mail sent directly from the AWS SES console — is `unknown_message`,
 * not an error: the endpoint has no business failing over an event about a
 * message it never tracked.
 *
 * Not tenant-scoped by argument, because a webhook carries no tenant: the
 * provider message id, minted by the provider per send, *is* the scope. It
 * reaches exactly the row that recorded that send.
 */
export async function applyProviderEmailEvent(
  db: AppDb,
  input: {
    providerMessageId: string;
    status: ProviderEmailStatus;
    detail: string | null;
    occurredAt: Date;
    /**
     * Restrict the update to one shop's rows.
     *
     * Optional because SES has nothing to scope by — its event names a message
     * id and nothing else, and those ids come from DiveDay's own single
     * account. A provider whose events *do* carry a tenant
     * (WhatsApp names the sending phone number, H-20260916-may-dive-chain-share) passes it, so a delivery
     * outcome can never land on another shop's row even if a provider message
     * id were ever guessable or reused.
     */
    shopId?: string;
  },
): Promise<ApplyProviderEmailEventResult> {
  // A verdict a shop must chase -- `bounced`, `complained`, `failed` -- is
  // terminal for the send that produced it, and nothing softer may land on top
  // of it. The chronological guard below cannot hold this on its own: SES
  // publishes *both* a `Delivery` and a `Complaint` for the same message (a
  // complaint is by definition delivered first), and the delivery notification
  // can carry the later timestamp. Strict chronology then writes `delivered`
  // over `complained`, and because `listNotificationDeliveryIssues` reads
  // `providerStatus`, the complaint silently stops being an email issue on the
  // shop's dashboard -- the one place a shop would ever learn of it. The
  // mailbox simulator emits the two seconds apart; ordinary mail hides it
  // because a complaint usually arrives hours after its delivery.
  //
  // This *narrows* the update rather than reordering it. Two actionable events
  // still resolve by timestamp, so the deliberate "an older bounce does not
  // beat a newer delivered" behaviour keeps its meaning, and a fresh send
  // resets `providerStatus` to null so a genuine re-send starts clean.
  const isSofterVerdict = !ACTIONABLE_PROVIDER_STATUSES.some(
    (actionable) => actionable === input.status,
  );

  // Run first and unconditionally, because it is the only row that answers a
  // question the others cannot: which *channel* this verdict belongs to. A
  // booking-scoped waiver email writes both a `notification_deliveries` row and
  // a `waiver_deliveries` one, and the branch below returns as soon as the
  // first of those updates — so folding this in there would mean a bounce on a
  // booking's waiver never reached the button that offered to send it.
  const [updatedChannel] = await db
    .update(waiverDeliveries)
    .set({
      providerStatus: input.status,
      providerStatusAt: input.occurredAt,
      detail: input.detail,
    })
    .where(
      and(
        eq(waiverDeliveries.providerMessageId, input.providerMessageId),
        ...(input.shopId ? [eq(waiverDeliveries.shopId, input.shopId)] : []),
        or(
          isNull(waiverDeliveries.providerStatusAt),
          lte(waiverDeliveries.providerStatusAt, input.occurredAt),
        ),
        isSofterVerdict
          ? or(
              isNull(waiverDeliveries.providerStatus),
              notInArray(waiverDeliveries.providerStatus, [...ACTIONABLE_PROVIDER_STATUSES]),
            )
          : undefined,
      ),
    )
    .returning({ id: waiverDeliveries.id });

  const [updated] = await db
    .update(notificationDeliveries)
    .set({
      providerStatus: input.status,
      providerStatusAt: input.occurredAt,
      providerDetail: input.detail,
    })
    .where(
      and(
        eq(notificationDeliveries.providerMessageId, input.providerMessageId),
        ...(input.shopId ? [eq(notificationDeliveries.shopId, input.shopId)] : []),
        or(
          isNull(notificationDeliveries.providerStatusAt),
          lte(notificationDeliveries.providerStatusAt, input.occurredAt),
        ),
        isSofterVerdict
          ? or(
              isNull(notificationDeliveries.providerStatus),
              notInArray(notificationDeliveries.providerStatus, [...ACTIONABLE_PROVIDER_STATUSES]),
            )
          : undefined,
      ),
    )
    .returning({ id: notificationDeliveries.id });
  // The waiver record's own latest-attempt columns follow the same message id:
  // a confirmation that carried the waiver link shares its id with
  // the record, so a bounce must reach `getDiverWaiverRequestStatus` as well as
  // the per-channel row and the notification.
  const [updatedIndependent] = await db
    .update(waiverRecords)
    .set({
      deliveryProviderStatus: input.status,
      deliveryProviderStatusAt: input.occurredAt,
      deliveryError: input.detail,
    })
    .where(
      and(
        eq(waiverRecords.deliveryProviderMessageId, input.providerMessageId),
        ...(input.shopId ? [eq(waiverRecords.shopId, input.shopId)] : []),
        or(
          isNull(waiverRecords.deliveryProviderStatusAt),
          lte(waiverRecords.deliveryProviderStatusAt, input.occurredAt),
        ),
        isSofterVerdict
          ? or(
              isNull(waiverRecords.deliveryProviderStatus),
              notInArray(waiverRecords.deliveryProviderStatus, [...ACTIONABLE_PROVIDER_STATUSES]),
            )
          : undefined,
      ),
    )
    .returning({ id: waiverRecords.id });
  if (updated || updatedChannel || updatedIndependent) return "applied";

  // The condition filtered zero rows either because no delivery row carries
  // this provider message id, or because one exists but already holds a
  // status at or after `occurredAt`. Only this empty-result path pays for
  // the extra lookup to tell those two apart.
  const [existing] = await db
    .select({ id: notificationDeliveries.id })
    .from(notificationDeliveries)
    .where(
      and(
        eq(notificationDeliveries.providerMessageId, input.providerMessageId),
        ...(input.shopId ? [eq(notificationDeliveries.shopId, input.shopId)] : []),
      ),
    )
    .limit(1);
  const [existingIndependent] = await db
    .select({ id: waiverRecords.id })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.deliveryProviderMessageId, input.providerMessageId),
        ...(input.shopId ? [eq(waiverRecords.shopId, input.shopId)] : []),
      ),
    )
    .limit(1);
  const [existingChannel] = await db
    .select({ id: waiverDeliveries.id })
    .from(waiverDeliveries)
    .where(
      and(
        eq(waiverDeliveries.providerMessageId, input.providerMessageId),
        ...(input.shopId ? [eq(waiverDeliveries.shopId, input.shopId)] : []),
      ),
    )
    .limit(1);
  return existing || existingIndependent || existingChannel ? "stale" : "unknown_message";
}

/**
 * Open email issues for the staff dashboard; cancelled bookings need no
 * follow-up. An issue is either a send that never left (`failed`,
 * `not_configured`) or a send the provider later reported went nowhere —
 * a bounce or a spam complaint is invisible at send time and is the more
 * common real-world failure of the two.
 *
 * `window` bounds the result to trips departing in `[from, until]` — Today
 * only ever wants issues inside its own horizon, so the bound belongs in the
 * query, not a filter over every issue the shop has ever had.
 */
const otherChannel = alias(notificationDeliveries, "other_channel_delivery");

export async function listNotificationDeliveryIssues(
  db: AppDb,
  shopId: string,
  window: { from?: Date; until?: Date } = {},
) {
  return db
    .select({
      delivery: notificationDeliveries,
      booking: bookings,
      person: peopleWithRemoved,
      trip: tripsWithDeleted,
    })
    .from(notificationDeliveries)
    .innerJoin(bookings, eq(bookings.id, notificationDeliveries.bookingId))
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(notificationDeliveries.shopId, shopId),
        // Only the newest send of each message: a failure a later send
        // superseded is history, not an issue.
        latestDeliveryOnly(db),
        // Belt and braces: the batched resend feeds these ids straight into
        // a send, so the booking is pinned to the shop as well as the row.
        eq(bookings.shopId, shopId),
        or(
          inArray(notificationDeliveries.status, ["failed", "not_configured"]),
          inArray(notificationDeliveries.providerStatus, ACTIONABLE_PROVIDER_STATUSES),
        ),
        // A send held on purpose (a rehearsal, an address that bounced for
        // good, a demo shop) is not an issue: nothing was meant to leave
        // (ADR 20261012-rehearsal-departures). Except a reminder or recap to
        // a dead address: that diver is not hearing from the shop, and the
        // desk can fix the address.
        or(
          isNull(notificationDeliveries.sendErrorCode),
          notInArray(notificationDeliveries.sendErrorCode, [...HELD_SEND_ERROR_CODES]),
          and(
            eq(notificationDeliveries.sendErrorCode, "recipient_suppressed"),
            inArray(notificationDeliveries.kind, [
              "trip_reminder_7d",
              "trip_reminder_24h",
              "trip_recap",
            ]),
          ),
        ),
        // The same message reached the diver on another channel: the email
        // bounced and the text went.
        notExists(
          db
            .select({ one: sql`1` })
            .from(otherChannel)
            .where(
              and(
                eq(otherChannel.bookingId, notificationDeliveries.bookingId),
                eq(otherChannel.kind, notificationDeliveries.kind),
                ne(otherChannel.channel, notificationDeliveries.channel),
                eq(otherChannel.status, "sent"),
                isNull(otherChannel.supersededAt),
              ),
            ),
        ),
        seatNotCancelled,
        window.from ? gte(tripsWithDeleted.startsAt, window.from) : undefined,
        window.until ? lte(tripsWithDeleted.startsAt, window.until) : undefined,
      ),
    )
    .orderBy(desc(notificationDeliveries.attemptedAt));
}

/**
 * What a page may say about this booking's mail: nothing (`none`), that the confirmation left (`confirmation`), or that
 * it left carrying the waiver as its first step (`confirmationWithWaiver`).
 * A page may only promise mail it can see went out — a walk-in party member
 * with no address of their own, an unconfigured provider, or a rejected
 * recipient all leave the promise unearned (design/principles.md #4) — and a
 * diver whose signature still covers the trip is never told a waiver link is
 * coming, because no unsigned link was emailed for this booking. Returns a
 * plain fact, not words.
 */
export type BookingMailState = "none" | "confirmation" | "confirmationWithWaiver";

export async function bookingConfirmationMailState(
  db: AppDb,
  shopId: string,
  bookingId: string,
): Promise<BookingMailState> {
  const [confirmation] = await db
    .select({ kind: notificationDeliveries.kind })
    .from(notificationDeliveries)
    .where(
      and(
        eq(notificationDeliveries.shopId, shopId),
        eq(notificationDeliveries.bookingId, bookingId),
        eq(notificationDeliveries.status, "sent"),
        eq(notificationDeliveries.kind, "booking_confirmation"),
      ),
    )
    .limit(1);
  if (!confirmation) return "none";
  const [waiver] = await db
    .select({ id: waiverRecords.id })
    .from(waiverRecords)
    .innerJoin(waiverDeliveries, eq(waiverDeliveries.waiverRecordId, waiverRecords.id))
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.bookingId, bookingId),
        eq(waiverRecords.status, "pending"),
        eq(waiverDeliveries.channel, "email"),
        eq(waiverDeliveries.status, "sent"),
      ),
    )
    .limit(1);
  return waiver ? "confirmationWithWaiver" : "confirmation";
}
