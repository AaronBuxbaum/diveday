import { and, eq, gt, isNull, notInArray, or } from "drizzle-orm";
import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import { bookingAddress } from "@/db/bookings/booking-address";
import {
  issueBookingCapability,
  staleReadinessBookingForResend,
} from "@/db/bookings/booking-capabilities";
import type { AppDb, DbExecutor } from "@/db/client";
import { sendAndRecordNotification } from "@/db/messages/notifications";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  notificationDeliveries,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";
import type { DiverLocale } from "@/i18n/settings";
import { readinessLinkPath } from "@/lib/bookings/booking-capabilities";
import {
  notificationProviderSignal,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";

/**
 * A code, never a sentence and never anything about the diver. No `already_signed` twin: readiness has no
 * terminal state.
 */
export type ReadinessLinkRescue =
  | "sent"
  | "no_email"
  | "current_link_live"
  | "unavailable"
  | "failed";

/** Bounds a leaked dead URL independently of the rate limiter, which fails open. */
export const RESCUE_RESEND_COOLDOWN_MS = 15 * 60 * 1000;

const UNDELIVERED = ["bounced", "complained", "failed", "suppressed"] as const;

/** Read from the delivery trail; a failed or undelivered send does not count. */
async function mailedWithinCooldown(
  db: DbExecutor,
  input: { shopId: string; bookingId: string; now: Date },
): Promise<boolean> {
  const [recent] = await db
    .select({ id: notificationDeliveries.id })
    .from(notificationDeliveries)
    .where(
      and(
        eq(notificationDeliveries.shopId, input.shopId),
        eq(notificationDeliveries.bookingId, input.bookingId),
        eq(notificationDeliveries.kind, "readiness_link"),
        eq(notificationDeliveries.status, "sent"),
        or(
          isNull(notificationDeliveries.providerStatus),
          notInArray(notificationDeliveries.providerStatus, [...UNDELIVERED]),
        ),
        gt(
          notificationDeliveries.attemptedAt,
          new Date(input.now.getTime() - RESCUE_RESEND_COOLDOWN_MS),
        ),
      ),
    )
    .limit(1);
  return recent !== undefined;
}

/**
 * A diver's self-serve rescue for an aged-out trip-prep link, in the waiver page's shape
 * (`emailFreshWaiverLink`): a leaked stale URL must never trade for fresh access. The token goes only
 * to the address on file, the return is a bare code, and one mail per cooldown (`mailedWithinCooldown`).
 * A cancelled booking is refused by `issueBookingCapability`.
 */
/**
 * Decided from reads alone before the caller spends its rate-limit budget, so a leaked dead URL cannot
 * burn the budget its owner needs.
 */
export type ReadinessRescuePlan =
  | { ok: false; reason: ReadinessLinkRescue }
  | {
      ok: true;
      shopId: string;
      bookingId: string;
      personId: string;
      tripId: string;
      email: string;
      diverName: string;
      locale: DiverLocale;
      shopName: string;
      timezone: string;
      tripTitle: string;
      courseSession: boolean;
      origin: string;
    };

export async function planReadinessLinkRescue(
  db: AppDb,
  token: string,
  now: Date = nowDate(),
): Promise<ReadinessRescuePlan> {
  const stale = await staleReadinessBookingForResend(db, token, now);
  if (!stale) return { ok: false, reason: "unavailable" };

  // The booking and its trip both checked: `issueBookingCapability` does not fail closed on a cancelled
  // trip. Scoped by the capability's own shop, never the caller's input.
  const [context] = await db
    .select({
      personId: peopleWithRemoved.id,
      tripId: tripsWithDeleted.id,
      email: bookingAddress(peopleWithRemoved),
      diverName: peopleWithRemoved.fullName,
      personLocale: peopleWithRemoved.locale,
      shopName: shops.name,
      shopLocale: shops.defaultLocale,
      timezone: shops.timezone,
      tripTitle: tripsWithDeleted.title,
      courseId: tripsWithDeleted.courseId,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(
      and(
        eq(bookings.id, stale.bookingId),
        eq(bookings.shopId, stale.shopId),
        seatNotCancelled,
        eq(tripsWithDeleted.status, "scheduled"),
      ),
    )
    .limit(1);
  // One answer for all three, so a bearer learns nothing.
  if (!context) return { ok: false, reason: "unavailable" };
  if (!context.email) return { ok: false, reason: "no_email" };

  // Only with the booking known good does "we just mailed it" mean a working link.
  if (await mailedWithinCooldown(db, { ...stale, now })) {
    return { ok: false, reason: "current_link_live" };
  }

  const origin = publicAppUrl();
  if (!origin) return { ok: false, reason: "failed" };

  return {
    ok: true,
    shopId: stale.shopId,
    bookingId: stale.bookingId,
    personId: context.personId,
    tripId: context.tripId,
    email: context.email,
    diverName: context.diverName,
    locale: recipientLocale(context.personLocale, context.shopLocale),
    shopName: context.shopName,
    timezone: context.timezone,
    tripTitle: context.tripTitle,
    courseSession: context.courseId !== null,
    origin,
  };
}

/**
 * The cooldown guard is re-checked inside a transaction holding the booking row: `checkRateLimit` fails
 * open, so an unserialized guard is the only thing between a leaked URL and unbounded mail.
 */
export async function sendPlannedReadinessLink(
  db: AppDb,
  plan: Extract<ReadinessRescuePlan, { ok: true }>,
  now: Date = nowDate(),
): Promise<ReadinessLinkRescue> {
  const result = await withErasureCoordinatedBookingSend(
    db,
    {
      shopId: plan.shopId,
      bookingId: plan.bookingId,
      expectedPersonId: plan.personId,
      expectedTripId: plan.tripId,
      expectedEmail: plan.email,
    },
    async (tx) => {
      if (await mailedWithinCooldown(tx, { ...plan, now })) return "raced" as const;
      const issued = await issueBookingCapability(tx, {
        shopId: plan.shopId,
        bookingId: plan.bookingId,
        purpose: "readiness",
        expectedPersonId: plan.personId,
        expectedTripId: plan.tripId,
        now,
        delivered: true,
      });
      if (!issued) return null;
      return sendAndRecordNotification(
        tx,
        {
          kind: "readiness_link",
          bookingId: plan.bookingId,
          shopId: plan.shopId,
          to: plan.email,
          locale: plan.locale,
          diverName: plan.diverName,
          shopName: plan.shopName,
          tripTitle: plan.tripTitle,
          ...(plan.courseSession ? { courseSession: true } : {}),
          readinessUrl: new URL(readinessLinkPath(issued.token), `${plan.origin}/`).toString(),
          expiresAt: issued.expiresAt,
          timezone: plan.timezone,
        },
        { signal: notificationProviderSignal() },
      );
    },
  );
  if (result === "raced") return "current_link_live";
  if (!result) return "unavailable";
  if (result === null) return "unavailable";
  // Never claim mail is on its way when nothing left.
  return result.status === "sent" ? "sent" : "failed";
}

/** Both halves with no budget between, for tests; the action calls the halves directly. */
export async function emailFreshReadinessLink(
  db: AppDb,
  token: string,
  now: Date = nowDate(),
): Promise<ReadinessLinkRescue> {
  const plan = await planReadinessLinkRescue(db, token, now);
  return plan.ok ? sendPlannedReadinessLink(db, plan, now) : plan.reason;
}
