import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { SETTLEMENT_ON_CANCELLED_SEAT } from "@/db/money/payment-operations";
import { queueMediaDeletion } from "@/db/platform/media-deletions";
import {
  bookings,
  cards,
  gearItems,
  gearReservations,
  gearServiceEvents,
  includingDeleted,
  includingRemoved,
  mediaDeletionAttempts,
  paymentOperationIntents,
  people,
  peopleWithRemoved,
  processorErasureObligations,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { recordProcessorErasureObligations } from "@/features/records/processor-erasure";
import { ATTEMPT_RULES } from "@/lib/platform/attempts";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { HOUR_MS } from "@/lib/time/clock";

/**
 * The back-office trouble panels that only render when something has gone
 * wrong, one function per fact (`src/test/shop-facts/index.ts`): stuck payment
 * operations and owed refunds on the Orders index, stuck media deletions and
 * owed processor erasures in Settings' "Data & integrations" group, the
 * rating-withheld banner on Reviews, and a diver's no-card declaration on the
 * diver record. A shop sees them on its worst day, which is why they are
 * photographed, and why the demo shop must never carry them by default: a demo
 * permanently shouting that four payments are broken is a worse demo
 * (`src/db/seed/front-desk.ts` seeds its payment `succeeded` for that reason).
 *
 * Each Playwright worker has its own server and in-memory PGlite database
 * (`e2e/servers.ts`), reset before every test (`e2e/fixtures.ts`), so these
 * writes cannot reach another capture.
 */

/**
 * A diver who said they hold no card, so the record's warning panel and its
 * staff eraser can be exercised without putting a permanent warning in the demo
 * seed. Nadia Petrov is a healthy, uncarded fixture diver; the exact name keeps
 * this state deterministic and keeps unrelated trouble panels from coupling to
 * the first-person ordering.
 */
export async function declareNoCard(db: AppDb, shopId: string, now: Date): Promise<void> {
  const [nadia] = await db
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(eq(peopleWithRemoved.shopId, shopId), eq(peopleWithRemoved.fullName, "Nadia Petrov")),
    );
  if (nadia) {
    await db.delete(cards).where(and(eq(cards.kind, "nitrox"), eq(cards.personId, nadia.id)));
    await db.delete(cards).where(and(eq(cards.kind, "specialty"), eq(cards.personId, nadia.id)));
    await db.delete(cards).where(and(eq(cards.kind, "level"), eq(cards.personId, nadia.id)));
  }
  await db
    .update(peopleWithRemoved)
    .set({
      noCertificationDeclaredAt: now,
      noCertificationClearedAt: null,
      noCertificationClearedByPersonId: null,
    })
    .where(
      and(eq(peopleWithRemoved.shopId, shopId), eq(peopleWithRemoved.fullName, "Nadia Petrov")),
    );
}

/**
 * A payment operation nobody ever confirmed. The `payment_operation` kind of
 * `listUnfinished` reads `started` intents older than
 * ATTEMPT_RULES.payment_operation.stuckAfterMs, so the row is backdated past
 * that window rather than merely left open.
 */
export async function leavePaymentUnconfirmed(db: AppDb, shopId: string, now: Date): Promise<void> {
  const [firstTrip] = await db
    .select({ id: tripsWithDeleted.id })
    .from(includingDeleted(tripsWithDeleted))
    .where(eq(tripsWithDeleted.shopId, shopId))
    .orderBy(tripsWithDeleted.startsAt)
    .limit(1);
  await db
    .insert(paymentOperationIntents)
    .values({
      shopId,
      kind: "checkout_session",
      status: "started",
      tripId: firstTrip?.id ?? null,
      stripeObjectId: "cs_e2e_stuck",
      startedAt: new Date(now.getTime() - ATTEMPT_RULES.payment_operation.stuckAfterMs * 4),
    })
    .onConflictDoNothing();
}

export async function holdMoneyForACancelledSeat(
  db: AppDb,
  shopId: string,
  now: Date,
): Promise<void> {
  const [seat] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(people, eq(people.id, bookings.personId))
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(eq(bookings.shopId, shopId))
    .orderBy(people.fullName, trips.startsAt, bookings.id)
    .limit(1);
  if (!seat) throw new Error("the seed has no booking");
  await db.insert(paymentOperationIntents).values({
    shopId,
    kind: "refund",
    bookingId: seat.id,
    amountCents: 2_000,
    stripeObjectId: "cs_e2e_held",
    errorMessage: SETTLEMENT_ON_CANCELLED_SEAT,
    startedAt: new Date(now.getTime() - HOUR_MS),
  });
}

/**
 * A photo delete the provider refused. `failed` rather than a stale `pending`:
 * both render, but a failure carries a `lastError` for the panel to show, and
 * it does not depend on the frozen clock having moved past
 * ATTEMPT_RULES.media_deletion.stuckAfterMs.
 */
export async function refuseAPhotoDelete(db: AppDb, shopId: string, now: Date): Promise<void> {
  const attempt = await queueMediaDeletion(db, {
    shopId,
    kind: "recap_photo",
    url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/stuck-e2e.jpg",
  });
  if (!attempt) return;
  await db
    .update(mediaDeletionAttempts)
    .set({
      status: "failed",
      attempts: 2,
      lastError: "Blob storage returned 503",
      createdAt: new Date(now.getTime() - ATTEMPT_RULES.media_deletion.stuckAfterMs * 4),
    })
    .where(eq(mediaDeletionAttempts.id, attempt.id));
}

/**
 * Two erasures Stripe still owes, one per target kind, so the capture shows both
 * the row DiveDay can retry and the invoice snapshot only a human can discharge.
 *
 * `created_at` is pulled onto the frozen clock: each row renders "raised
 * {date}", and `created_at` is `defaultNow()`, stamped by *Postgres*, which
 * `DIVEDAY_CLOCK` does not reach (see `dbNow`'s docblock in src/test/db.ts). The
 * capture otherwise read the real calendar and changed every midnight. Written
 * here rather than by teaching `recordProcessorErasureObligations` an optional
 * timestamp: production wants the database's own clock on this column.
 *
 * Matched on the external ids rather than on what the writer returned: it is
 * `onConflictDoNothing`, so against a database that already holds these rows it
 * returns an EMPTY array, and the fleet re-posts this fact.
 */
export async function oweStripeTwoErasures(
  db: AppDb,
  shopId: string,
  actorId: string,
  now: Date,
): Promise<void> {
  const externalIds = ["cus_e2e_owed", "in_e2e_owed"] as const;
  // The reset preserves permanent staff and their real obligations. Give this
  // trouble state its own erased fixture person so it cannot leak to the next capture.
  const hash = createHash("sha256").update(`owed-erasures:${shopId}`).digest("hex");
  const personId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  await db
    .insert(peopleWithRemoved)
    .values({
      id: personId,
      shopId,
      fullName: "Erased diver",
      deletedAt: now,
      anonymizedAt: now,
      anonymizedByPersonId: actorId,
    })
    .onConflictDoNothing({ target: peopleWithRemoved.id });
  await recordProcessorErasureObligations(db, {
    shopId,
    personId,
    targets: [
      { target: "stripe_customer", externalId: externalIds[0], stripeAccountId: "acct_e2e_test" },
      {
        target: "stripe_invoice_snapshot",
        externalId: externalIds[1],
        stripeAccountId: "acct_e2e_test",
      },
    ],
  });
  await db
    .update(processorErasureObligations)
    .set({ createdAt: now })
    .where(
      and(
        eq(processorErasureObligations.shopId, shopId),
        inArray(processorErasureObligations.externalId, externalIds),
      ),
    );
}

/**
 * Gear on its worst day (ADR 20260815-minimal-gear-register): one diver's kit
 * dragged into the past so the register's Overdue group wears its amber "was
 * due" state and Today gains its gear-overdue row, and one tank's
 * visual-inspection clock expired so the service sentence and the unit page
 * show the overdue grammar. Backdated in place rather than seeded: the demo
 * fleet stays calm (seed/gear.ts keeps every clock ahead).
 */
export async function runGearOverdue(
  db: AppDb,
  shopId: string,
  now: Date,
  timezone: string,
): Promise<void> {
  const overdueWindow = {
    reservedFrom: calendarDateInTimezone(new Date(now.getTime() - 4 * 24 * HOUR_MS), timezone),
    reservedUntil: calendarDateInTimezone(new Date(now.getTime() - 2 * 24 * HOUR_MS), timezone),
  };
  const [overdueUnit] = await db
    .select({ id: gearItems.id })
    .from(gearItems)
    .where(and(eq(gearItems.shopId, shopId), eq(gearItems.label, "BCD #2")));
  // The whole kit that went out with BCD #2 (its regulator and wetsuit ride the
  // same booking) comes back late together: three units on the register, one
  // combined row on Today.
  const [overdueKit] = overdueUnit
    ? await db
        .select({ bookingId: gearReservations.bookingId })
        .from(gearReservations)
        .where(
          and(
            eq(gearReservations.gearItemId, overdueUnit.id),
            isNull(gearReservations.returnedAt),
            isNull(gearReservations.releasedAt),
          ),
        )
        .orderBy(gearReservations.reservedFrom, gearReservations.bookingId)
        .limit(1)
    : [];
  if (overdueKit?.bookingId) {
    await db
      .update(gearReservations)
      .set({ ...overdueWindow, checkedOutAt: new Date(now.getTime() - 4 * 24 * HOUR_MS) })
      .where(
        and(
          eq(gearReservations.shopId, shopId),
          eq(gearReservations.bookingId, overdueKit.bookingId),
        ),
      );
  }
  const [lapsedTank] = await db
    .select({ id: gearItems.id })
    .from(gearItems)
    .where(and(eq(gearItems.shopId, shopId), eq(gearItems.label, "AL80-03")));
  if (lapsedTank) {
    await db
      .update(gearServiceEvents)
      .set({
        nextDueOn: calendarDateInTimezone(new Date(now.getTime() - 35 * 24 * HOUR_MS), timezone),
      })
      .where(
        and(
          eq(gearServiceEvents.gearItemId, lapsedTank.id),
          eq(gearServiceEvents.kind, "visual_inspection"),
        ),
      );
  }
}
