import { and, eq, gte, inArray, isNull, lte, not, or, sql } from "drizzle-orm";
import { bookingPayments, bookings, paymentOperationIntents, seatMarks, trips } from "@/db/schema";
import { SEAT_SETTLING_STATUSES } from "@/lib/bookings/group-holds";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";

export const groupHoldDue = (now: Date) => lte(bookings.groupHoldUntil, now);

const departureHasStarted = (now: Date) =>
  sql`exists (select 1 from ${trips} where ${and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId), lte(trips.startsAt, now))})`;

const seatIsSettled = sql`exists (select 1 from ${bookingPayments} where ${and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, bookings.shopId), inArray(bookingPayments.status, [...SEAT_SETTLING_STATUSES]))})`;

const checkoutIsOpening = (now: Date) =>
  sql`exists (select 1 from ${paymentOperationIntents} where ${and(eq(paymentOperationIntents.id, bookings.pendingCheckoutIntentId), eq(paymentOperationIntents.shopId, bookings.shopId), eq(paymentOperationIntents.status, "started"), gte(paymentOperationIntents.startedAt, new Date(now.getTime() - PAYMENT_CLAIM_STALE_AFTER_MS)))})`;

const crewHasMarkedSeat = sql`exists (select 1 from ${seatMarks} where ${and(eq(seatMarks.bookingId, bookings.id), eq(seatMarks.shopId, bookings.shopId))})`;

export const groupHoldKeepsSeat = (now: Date) =>
  or(
    isNull(bookings.groupHoldUntil),
    not(groupHoldDue(now)),
    departureHasStarted(now),
    seatIsSettled,
    checkoutIsOpening(now),
    crewHasMarkedSeat,
  );
