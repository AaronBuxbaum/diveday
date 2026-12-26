import { and, eq, gte, inArray, isNull, lte, not, or, sql } from "drizzle-orm";
import { deskTrailSaysArrived } from "@/db/boarding/arrival-provenance";
import {
  bookingPayments,
  bookings,
  crewMarks,
  paymentOperationIntents,
  seatMarks,
  trips,
} from "@/db/schema";
import { SEAT_SETTLING_STATUSES } from "@/lib/bookings/group-holds";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";

const crewHasMarkedDiver = sql`(exists (select 1 from ${seatMarks} where ${and(eq(seatMarks.bookingId, bookings.id), eq(seatMarks.tripId, bookings.tripId), eq(seatMarks.shopId, bookings.shopId))}) or exists (select 1 from ${crewMarks} where ${and(eq(crewMarks.crewPersonId, bookings.personId), eq(crewMarks.tripId, bookings.tripId), eq(crewMarks.shopId, bookings.shopId))}))`;

const diverHasBeenSeen = sql`(${crewHasMarkedDiver} or ${deskTrailSaysArrived})`;

export const groupHoldDue = (now: Date) =>
  sql`(${lte(bookings.groupHoldUntil, now)} and not ${diverHasBeenSeen})`;

export const groupHoldAllowsPayment = (now: Date) =>
  or(isNull(bookings.groupHoldUntil), not(groupHoldDue(now)));

export const payByDeadline =
  sql`case when ${diverHasBeenSeen} then null else ${bookings.groupHoldUntil} end`
    .mapWith(bookings.groupHoldUntil)
    .nullable();

const departureHasStarted = (now: Date) =>
  sql`exists (select 1 from ${trips} where ${and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId), lte(trips.startsAt, now))})`;

const seatIsSettled = sql`exists (select 1 from ${bookingPayments} where ${and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, bookings.shopId), inArray(bookingPayments.status, [...SEAT_SETTLING_STATUSES]))})`;

const checkoutIsOpening = (now: Date) =>
  sql`exists (select 1 from ${paymentOperationIntents} where ${and(eq(paymentOperationIntents.id, bookings.pendingCheckoutIntentId), eq(paymentOperationIntents.shopId, bookings.shopId), eq(paymentOperationIntents.status, "started"), gte(paymentOperationIntents.startedAt, new Date(now.getTime() - PAYMENT_CLAIM_STALE_AFTER_MS)))})`;

export const groupHoldKeepsSeat = (now: Date) =>
  or(groupHoldAllowsPayment(now), departureHasStarted(now), seatIsSettled, checkoutIsOpening(now));
