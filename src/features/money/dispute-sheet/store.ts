import { and, asc, desc, eq, inArray, isNotNull, lt, lte, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordDiverActivity } from "@/db/platform/operations";
import { queryAll, unshownOrder } from "@/db/platform/query-helpers";
import { seatMarks } from "@/db/schema";
import {
  activityEvents,
  bookingArrivalEvents,
  bookings,
  includingDeleted,
  includingRemoved,
  orderLineItems,
  orders,
  peopleWithRemoved,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema/index";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";
import { shopDayBounds } from "@/lib/time/zoned";
import { assembleDisputeSheet, DISPUTE_ACTIVITY_CODES, type DisputeSheet } from "./rules";

type DisputeSeatScope = {
  shopId: string;
  timezone: string;
  bookingId: string;
  personId: string;
  tripId: string;
  startsAt: Date;
  identityHeld: boolean;
};

// Person-scoped, at or before the departure; an imported paper by its day. The status is never selected: a referral is medical.
function disputeWaiver(db: DbExecutor, seat: DisputeSeatScope) {
  const { shopId, timezone, identityHeld } = seat;
  return identityHeld
    ? Promise.resolve([])
    : db
        .select({
          signedAt: waiverRecords.signedAt,
          signedName: waiverRecords.signedName,
          signatureMethod: waiverRecords.signatureMethod,
          templateTitle: waiverRecords.templateTitle,
          templateVersion: waiverRecords.templateVersion,
        })
        .from(waiverRecords)
        .where(
          and(
            eq(waiverRecords.shopId, shopId),
            eq(waiverRecords.personId, seat.personId),
            inArray(waiverRecords.status, ["completed", "medical_review"]),
            isNotNull(waiverRecords.signedAt),
            or(
              lte(waiverRecords.signedAt, seat.startsAt),
              and(
                eq(waiverRecords.signatureMethod, "imported"),
                lt(waiverRecords.signedAt, shopDayBounds(seat.startsAt, timezone).to),
              ),
            ),
          ),
        )
        .orderBy(...unshownOrder(desc(waiverRecords.signedAt), desc(waiverRecords.id)))
        .limit(1);
}

function disputeActivity(db: DbExecutor, seat: DisputeSeatScope) {
  const { shopId, bookingId, identityHeld } = seat;
  return db
    .select({
      code: activityEvents.code,
      params: activityEvents.params,
      occurredAt: activityEvents.occurredAt,
      seq: activityEvents.seq,
    })
    .from(activityEvents)

    .where(
      and(
        eq(activityEvents.shopId, shopId),
        inArray(activityEvents.code, [...DISPUTE_ACTIVITY_CODES]),
        or(
          // The writers that name the seat: check-in, no-show, the money acts.
          eq(activityEvents.bookingId, bookingId),
          // The diver's own cancel from their trip link is written on the
          // departure with the diver as its actor. A held seat's matched
          // person is not known to be who booked, so it claims none.
          identityHeld
            ? undefined
            : and(
                eq(activityEvents.tripId, seat.tripId),
                eq(activityEvents.actorPersonId, seat.personId),
                inArray(activityEvents.code, ["seat_self_cancelled", "seat_self_refunded"]),
              ),
        ),
      ),
    );
}

function disputeArrivals(db: DbExecutor, shopId: string, bookingId: string) {
  const recorders = alias(includingRemoved(peopleWithRemoved), "recorders");
  return db
    .select({
      status: bookingArrivalEvents.status,
      occurredAt: bookingArrivalEvents.occurredAt,
      createdAt: bookingArrivalEvents.createdAt,
      seq: bookingArrivalEvents.seq,
      source: bookingArrivalEvents.source,
      recordedByName: recorders.fullName,
    })
    .from(bookingArrivalEvents)
    .innerJoin(
      recorders,
      and(eq(recorders.id, bookingArrivalEvents.recordedByPersonId), eq(recorders.shopId, shopId)),
    )
    .where(
      and(eq(bookingArrivalEvents.shopId, shopId), eq(bookingArrivalEvents.bookingId, bookingId)),
    );
}

// No `note`: a crew member's sentence about a missing diver is theirs, not
// evidence the shop hands a card network.
function disputeRollCalls(db: DbExecutor, shopId: string, bookingId: string) {
  const recorders = alias(includingRemoved(peopleWithRemoved), "recorders");
  return db
    .select({
      checkpoint: seatMarks.checkpoint,
      status: seatMarks.status,
      statementStatus: seatMarks.statementStatus,
      evidenceConflict: seatMarks.evidenceConflict,
      occurredAt: seatMarks.occurredAt,
      createdAt: seatMarks.createdAt,
      seq: seatMarks.seq,
      source: seatMarks.source,
      recordedByName: recorders.fullName,
    })
    .from(seatMarks)
    .innerJoin(
      recorders,
      and(eq(recorders.id, seatMarks.recordedByPersonId), eq(recorders.shopId, shopId)),
    )
    .where(and(eq(seatMarks.shopId, shopId), eq(seatMarks.bookingId, bookingId)));
}

/**
 * Every select names its columns: that is the privacy control, since `waiver_records` holds medical
 * answers and the sheet leaves the shop. Every table is shop-scoped; null means no sheet.
 */
export async function getDisputeSheet(
  db: DbExecutor,
  {
    shopId,
    orderId,
    shopName,
    timezone,
    generatedAt = nowDate(),
  }: { shopId: string; orderId: string; shopName: string; timezone: string; generatedAt?: Date },
): Promise<DisputeSheet | null> {
  if (!isUuid(shopId) || !isUuid(orderId)) return null;

  const [order] = await db
    .select({
      description: orders.description,
      status: orders.status,
      currency: orders.currency,
      totalCents: orders.totalCents,
      taxCents: orders.taxCents,
      amountPaidCents: orders.amountPaidCents,
      refundedCents: orders.refundedCents,
      createdAt: orders.createdAt,
      paidAt: orders.paidAt,
      bookingId: orders.bookingId,
    })
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.shopId, shopId)))
    .limit(1);
  if (!order?.bookingId) return null;
  const bookingId = order.bookingId;

  const [seat] = await db
    .select({
      tripId: bookings.tripId,
      personId: bookings.personId,
      fullName: peopleWithRemoved.fullName,
      heldAt: bookings.identityUnconfirmedAt,
      bookedAs: bookings.identityBookedAs,
      tripTitle: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      plannedDives: tripsWithDeleted.plannedDives,
    })
    .from(bookings)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, bookings.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (!seat) return null;

  const identityHeld = seat.heldAt !== null;
  const scope = {
    shopId,
    timezone,
    bookingId,
    personId: seat.personId,
    tripId: seat.tripId,
    startsAt: seat.startsAt,
    identityHeld,
  };

  const [lines, waivers, arrivals, rollCalls, activity] = await queryAll(db, [
    () =>
      db
        .select({
          description: orderLineItems.description,
          kind: orderLineItems.kind,
          quantity: orderLineItems.quantity,
          unitAmountCents: orderLineItems.unitAmountCents,
        })
        .from(orderLineItems)
        .where(and(eq(orderLineItems.orderId, orderId), eq(orderLineItems.shopId, shopId)))
        .orderBy(orderLineItems.createdAt, asc(orderLineItems.description), asc(orderLineItems.id)),
    () => disputeWaiver(db, scope),
    () => disputeArrivals(db, shopId, bookingId),
    () => disputeRollCalls(db, shopId, bookingId),
    () => disputeActivity(db, scope),
  ]);

  return assembleDisputeSheet({
    shopName,
    timezone,
    generatedAt,
    diverName: identityHeld ? seat.bookedAs?.trim() || seat.fullName : seat.fullName,
    identityHeld,
    trip: { title: seat.tripTitle, startsAt: seat.startsAt, plannedDives: seat.plannedDives },
    order: { ...order, description: order.description ?? "", lines },
    waiver: waivers[0] ?? null,
    arrivalEvents: arrivals,
    rollCallEvents: rollCalls,
    activity,
  });
}

/** A held seat writes no line: the record would be the matched person's. Never throws. */
export async function recordDisputeSheetOpened(
  db: AppDb,
  { shopId, orderId, actorPersonId }: { shopId: string; orderId: string; actorPersonId: string },
): Promise<boolean> {
  if (!isUuid(shopId) || !isUuid(orderId)) return false;
  const [seat] = await db
    .select({ personId: bookings.personId, heldAt: bookings.identityUnconfirmedAt })
    .from(orders)
    .innerJoin(bookings, and(eq(bookings.id, orders.bookingId), eq(bookings.shopId, shopId)))
    .where(and(eq(orders.id, orderId), eq(orders.shopId, shopId)))
    .limit(1);
  if (!seat || seat.heldAt) return false;
  return recordDiverActivity(db, {
    shopId,
    personId: seat.personId,
    actorPersonId,
    code: "dispute_sheet_printed",
  });
}
