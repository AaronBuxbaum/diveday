import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { hasLiveDeliveredReadinessLink } from "@/db/bookings/booking-capability-stale";
import type { AppDb } from "@/db/client";
import { sendAndRecordNotification } from "@/db/messages/notifications";
import { recordTripActivity } from "@/db/platform/operations";
import {
  bookings,
  includingDeleted,
  notificationDeliveries,
  people,
  shops,
  tripsWithDeleted,
} from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";
import {
  latestDiveDayBooking,
  planLogEntryLink,
  sendYourDayLink,
} from "@/features/bookings/your-days";
import { readinessLinkPath, seatAddressIsLeadTyped } from "@/lib/bookings/booking-capabilities";
import { notificationProviderSignal, recipientLocale } from "@/lib/messages/notifications";
import { type Email, toEmailOrNull } from "@/lib/people/email";
import { log } from "@/lib/platform/log";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { nowDate } from "@/lib/time/clock";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";

/**
 * The "Can't find your link?" rescue. Its return value is never read: the caller redirects first so the response cannot reveal whether an email matched. Failures are swallowed per booking.
 * The rate limit (`findMyBookingByEmail`) is spent only once a booking actually needs a fresh mint, so knowing an address cannot drain its budget.
 * Current bookings get one email each, never a digest naming every trip; an address with only past days gets its latest log entry (H-20261014-other-days-send-fresh).
 */
export async function sendFindMyBookingLinks(
  db: AppDb,
  input: { shopId: string; email: string; origin: string; now?: Date },
): Promise<void> {
  const now = input.now ?? nowDate();
  const email = toEmailOrNull(input.email);
  if (!email) return;

  const [shop] = await db
    .select({ name: shops.name, defaultLocale: shops.defaultLocale, timezone: shops.timezone })
    .from(shops)
    .where(eq(shops.id, input.shopId))
    .limit(1);
  if (!shop) return;

  const rows = await db
    .select({
      bookingId: bookings.id,
      personId: bookings.personId,
      tripId: bookings.tripId,
      diverName: people.fullName,
      personLocale: people.locale,
      tripTitle: tripsWithDeleted.title,
      courseId: tripsWithDeleted.courseId,
      contactTypedByLeadAt: bookings.contactTypedByLeadAt,
      claimedAt: bookings.claimedAt,
    })
    .from(bookings)
    .innerJoin(people, eq(people.id, bookings.personId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(people.email, email),
        seatNotCancelled,
        eq(tripsWithDeleted.status, "scheduled"),
        // `DEPARTURE_BUFFER_MS` as a constant: the comparison runs in Postgres.
        gt(tripsWithDeleted.startsAt, new Date(now.getTime() - DEPARTURE_BUFFER_MS)),
      ),
    );

  if (rows.length === 0) {
    await sendLatestLogEntry(db, { shopId: input.shopId, email, now, origin: input.origin });
    return;
  }

  // Decide first, spend second; every mint re-checks under a row lock.
  const candidates: typeof rows = [];
  for (const row of rows) {
    // A lead-typed address on a minor's seat cannot prove a guardian.
    if (seatAddressIsLeadTyped(row)) continue;
    const live = await hasLiveDeliveredReadinessLink(db, {
      shopId: input.shopId,
      bookingId: row.bookingId,
      now,
    });
    if (!live) candidates.push(row);
  }
  if (candidates.length === 0) return;

  if (
    !(
      await checkRateLimit(
        rateLimitKey("find-my-booking-email", email),
        RATE_LIMITS.findMyBookingByEmail,
      )
    ).allowed
  ) {
    return;
  }

  for (const row of candidates) {
    // One booking's failure, lock waits included, must not stop the rest.
    try {
      // Decide and mint in one transaction holding the booking row, so concurrent requests cannot double-issue.
      const result = await withErasureCoordinatedBookingSend(
        db,
        {
          shopId: input.shopId,
          bookingId: row.bookingId,
          expectedPersonId: row.personId,
          expectedTripId: row.tripId,
          expectedEmail: email,
        },
        async (tx) => {
          if (
            await hasLiveDeliveredReadinessLink(tx, {
              shopId: input.shopId,
              bookingId: row.bookingId,
              now,
            })
          ) {
            return null;
          }
          const issued = await issueBookingCapability(tx, {
            shopId: input.shopId,
            bookingId: row.bookingId,
            purpose: "readiness",
            expectedPersonId: row.personId,
            expectedTripId: row.tripId,
            now,
            delivered: true,
          });
          if (!issued) return null;
          return sendAndRecordNotification(
            tx,
            {
              kind: "readiness_link",
              bookingId: row.bookingId,
              shopId: input.shopId,
              to: email,
              locale: recipientLocale(row.personLocale, shop.defaultLocale),
              diverName: row.diverName,
              shopName: shop.name,
              tripTitle: row.tripTitle,
              ...(row.courseId ? { courseSession: true } : {}),
              readinessUrl: new URL(readinessLinkPath(issued.token), `${input.origin}/`).toString(),
              expiresAt: issued.expiresAt,
              timezone: shop.timezone,
            },
            { signal: notificationProviderSignal() },
          );
        },
      ).catch(() => null);
      if (!result) continue;
      // Best-effort trail line, never why a sent link looks unsent.
      if (result?.status === "sent") {
        await db
          .transaction((tx) =>
            recordTripActivity(tx, {
              shopId: input.shopId,
              tripId: row.tripId,
              actorPersonId: row.personId,
              entry: { code: "booking_link_requested" },
            }),
          )
          .catch(() => null);
      }
    } catch (error) {
      log("find_my_booking.resend_failed", "error", {
        bookingId: row.bookingId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
    }
  }
}

/** How long one log-entry send for a booking stands before find-my-booking will send another. */
const LOG_ENTRY_RESEND_GAP_MS = 24 * 60 * 60 * 1000;

/** One email, the newest dive day's recap link (H-20261014-other-days-send-fresh). A recap link is stateless, so the guard is a readiness-link delivery in the last day; only then is the budget spent. */
async function sendLatestLogEntry(
  db: AppDb,
  input: { shopId: string; email: Email; now: Date; origin: string },
): Promise<void> {
  const matches = await db
    .select({ personId: people.id })
    .from(people)
    .where(
      and(
        eq(people.shopId, input.shopId),
        eq(people.email, input.email),
        isNull(people.anonymizedAt),
      ),
    )
    .orderBy(desc(people.createdAt), asc(people.fullName), asc(people.id))
    .limit(1);
  const personId = matches[0]?.personId;
  if (!personId) return;
  const latest = await latestDiveDayBooking(db, { shopId: input.shopId, personId, now: input.now });
  if (!latest) return;

  const [recent] = await db
    .select({ id: notificationDeliveries.id })
    .from(notificationDeliveries)
    .where(
      and(
        eq(notificationDeliveries.shopId, input.shopId),
        eq(notificationDeliveries.bookingId, latest.bookingId),
        eq(notificationDeliveries.kind, "readiness_link"),
        gt(
          notificationDeliveries.attemptedAt,
          new Date(input.now.getTime() - LOG_ENTRY_RESEND_GAP_MS),
        ),
      ),
    )
    .limit(1);
  if (recent) return;

  const plan = await planLogEntryLink(db, {
    shopId: input.shopId,
    day: latest,
    origin: input.origin,
  });
  if (!plan.ok) return;
  if (
    !(
      await checkRateLimit(
        rateLimitKey("find-my-booking-email", input.email),
        RATE_LIMITS.findMyBookingByEmail,
      )
    ).allowed
  ) {
    return;
  }
  try {
    await sendYourDayLink(db, plan, input.now);
  } catch (error) {
    log("find_my_booking.log_entry_failed", "error", {
      bookingId: latest.bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
}
