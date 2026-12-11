import { and, desc, eq, inArray, isNotNull, lte, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordDiverActivity } from "@/db/platform/operations";
import { queryAll } from "@/db/platform/query-helpers";
import { seatMarks } from "@/db/schema";
import {
  activityEventsAllAudiences,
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
import { assembleDisputeSheet, DISPUTE_ACTIVITY_CODES, type DisputeSheet } from "./rules";

/** The page's gate, re-exported so the sheet page reads through this one module. */
export { canPersonExportDisputeSheet } from "@/db/accounts/authz";

/**
 * **The reader behind a seat's dispute sheet**.
 *
 * Every select here names its columns. That is the privacy control, not a
 * style choice: the sheet leaves the shop, and `waiver_records` holds the
 * diver's medical answers, a physician's name and the referral state a
 * `select()` would hand back whole. The waiver read below asks for six columns
 * and none of them is a medical field, so the answers never enter this
 * process's sheet path at all. `assembleDisputeSheet` (src/features/money/dispute-sheet/rules.ts)
 * is the second wall and the one that decides what may print.
 *
 * Gate and tenancy are the caller's and this reader's, in that order: the page
 * checks `canPersonExportDisputeSheet` through `requireShopSurface`; every
 * table touched here carries `shopId` in its predicate, so an order id from
 * another shop selects nothing and the answer is null.
 *
 * Null means "no sheet": an unknown order, another shop's order, or an order
 * raised for no seat (a gear sale, a package) — there is nobody to have turned
 * up.
 */
export async function getDisputeSheet(
  db: DbExecutor,
  shopId: string,
  orderId: string,
  shopName: string,
  timezone: string,
  generatedAt: Date = nowDate(),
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

  const recorders = alias(includingRemoved(peopleWithRemoved), "recorders");
  const identityHeld = seat.heldAt !== null;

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
        .orderBy(orderLineItems.createdAt),
    // The diver's newest signature at or before the departure. A diver signs
    // once per shop (`effectiveWaiverForBooking`), so this is person-scoped,
    // not booking-scoped; one signed after the boat left proves nothing about
    // the morning and is not shown. `medical_review` is a signed record too,
    // and the status itself is never selected: that a diver was referred is
    // medical information the sheet does not carry.
    () =>
      identityHeld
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
                lte(waiverRecords.signedAt, seat.startsAt),
              ),
            )
            .orderBy(desc(waiverRecords.signedAt))
            .limit(1),
    () =>
      db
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
          and(
            eq(recorders.id, bookingArrivalEvents.recordedByPersonId),
            eq(recorders.shopId, shopId),
          ),
        )
        .where(
          and(
            eq(bookingArrivalEvents.shopId, shopId),
            eq(bookingArrivalEvents.bookingId, bookingId),
          ),
        ),
    // No `note`: a crew member's sentence about a missing diver is theirs, not
    // evidence the shop hands a card network.
    () =>
      db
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
        .where(and(eq(seatMarks.shopId, shopId), eq(seatMarks.bookingId, bookingId))),
    () =>
      db
        .select({
          code: activityEventsAllAudiences.code,
          params: activityEventsAllAudiences.params,
          occurredAt: activityEventsAllAudiences.occurredAt,
          seq: activityEventsAllAudiences.seq,
        })
        .from(activityEventsAllAudiences)

        .where(
          and(
            eq(activityEventsAllAudiences.shopId, shopId),
            inArray(activityEventsAllAudiences.code, [...DISPUTE_ACTIVITY_CODES]),
            or(
              // The writers that name the seat: check-in, no-show, the money acts.
              eq(activityEventsAllAudiences.bookingId, bookingId),
              // The diver's own cancel from their trip link is written on the
              // departure with the diver as its actor. A held seat's matched
              // person is not known to be who booked, so it claims none.
              identityHeld
                ? undefined
                : and(
                    eq(activityEventsAllAudiences.tripId, seat.tripId),
                    eq(activityEventsAllAudiences.actorPersonId, seat.personId),
                    inArray(activityEventsAllAudiences.code, [
                      "seat_self_cancelled",
                      "seat_self_refunded",
                    ]),
                  ),
            ),
          ),
        ),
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

/**
 * **Opening the sheet is on the diver's trail**, beside the record export that
 * also hands a diver's data to someone outside the shop. The line
 * lands on the booked person's record; a held seat writes none, because the
 * record it would land on is the matched person's, who may not be who booked.
 * Best effort and never throws: the sheet is already on screen.
 */
export async function recordDisputeSheetOpened(
  db: AppDb,
  shopId: string,
  orderId: string,
  actorPersonId: string,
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
