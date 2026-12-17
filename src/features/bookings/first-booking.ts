import { and, desc, eq, isNull } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { queryAll, unshownOrder } from "@/db/platform/query-helpers";
import type { PaymentStatus, WaiverRecord } from "@/db/schema/index";
import {
  bookingPayments,
  bookings,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
  waiverRecords,
  waiverTemplates,
} from "@/db/schema/index";
import { seatIsHeld } from "@/lib/boarding/no-show";
import { hasSailed } from "@/lib/trips/trips";
import { isCompletedWaiverCurrent } from "@/lib/waivers/waivers";

/** The shop's once-ever first-booking moment (ADR 20260827-first-light, decision 6): condition-derived, nothing stored. */
export type FirstBooking = {
  bookingId: string;
  tripId: string;
  tripTitle: string;
  startsAt: Date;
  diverName: string;
  priceCents: number | null;
  currency: string;
  paymentStatus: PaymentStatus | null;
  paymentAmountCents: number | null;
  paymentCurrency: string | null;
  waiverSigned: boolean;
};

/**
 * Exactly one booking ever (cancellations included; `limit 2` is the whole test), still live, and its departure not gone.
 * `no_show` is reachable for about an hour (`noShowGate` opens at departure, `hasSailed` an hour later); the status test ends the moment.
 * A deleted departure's booking still counts toward "is there a second?". Walk-ins count; imported `prior_visits` never fire it.
 */
export async function shopFirstBooking(
  db: DbExecutor,
  shopId: string,
  now: Date,
): Promise<FirstBooking | null> {
  const rows = await db
    .select({
      bookingId: bookings.id,
      status: bookings.status,
      tripId: tripsWithDeleted.id,
      tripTitle: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      tripDeletedAt: tripsWithDeleted.deletedAt,
      diverName: peopleWithRemoved.fullName,
      priceCents: tripsWithDeleted.priceCents,
      currency: shops.currency,
    })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(eq(bookings.shopId, shopId))
    .limit(2);

  const [only] = rows;
  if (rows.length !== 1 || !only) return null;
  if (!seatIsHeld(only.status)) return null;
  if (only.tripDeletedAt !== null) return null;
  if (hasSailed(only.startsAt, now)) return null;

  let paymentRows: { status: PaymentStatus; amountCents: number | null; currency: string }[] = [];
  let templateRows: { materialGeneration: number }[] = [];
  let waiverRows: WaiverRecord[] = [];
  [paymentRows, templateRows, waiverRows] = await queryAll(db, [
    () =>
      db
        .select({
          status: bookingPayments.status,
          amountCents: bookingPayments.amountCents,
          currency: bookingPayments.currency,
        })
        .from(bookingPayments)
        .where(
          and(eq(bookingPayments.shopId, shopId), eq(bookingPayments.bookingId, only.bookingId)),
        )
        .limit(1),
    () =>
      db
        .select({ materialGeneration: waiverTemplates.materialGeneration })
        .from(waiverTemplates)
        .where(and(eq(waiverTemplates.shopId, shopId), isNull(waiverTemplates.deletedAt)))
        .orderBy(desc(waiverTemplates.version))
        .limit(1),
    () =>
      db
        .select()
        .from(waiverRecords)
        .where(
          and(
            eq(waiverRecords.shopId, shopId),
            eq(waiverRecords.bookingId, only.bookingId),
            eq(waiverRecords.status, "completed"),
          ),
        )
        .orderBy(...unshownOrder(desc(waiverRecords.createdAt), desc(waiverRecords.id)))
        .limit(1),
  ]);
  const payment = paymentRows[0];
  const waiver = waiverRows[0];
  const currentTemplateGeneration = templateRows[0]?.materialGeneration ?? null;

  return {
    bookingId: only.bookingId,
    tripId: only.tripId,
    tripTitle: only.tripTitle,
    startsAt: only.startsAt,
    diverName: only.diverName,
    priceCents: only.priceCents,
    currency: only.currency,
    paymentStatus: payment?.status ?? null,
    paymentAmountCents: payment?.amountCents ?? null,
    paymentCurrency: payment?.currency ?? null,
    waiverSigned: waiver ? isCompletedWaiverCurrent(waiver, currentTemplateGeneration, now) : false,
  };
}
