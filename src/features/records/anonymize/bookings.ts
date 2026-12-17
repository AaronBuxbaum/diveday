import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { rewriteBoardingSnapshotReviewer } from "@/db/boarding/boarding-certification-snapshot";
import { markKindIs } from "@/db/boarding/roll-call-subject";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppTransaction } from "@/db/client";
import {
  bookingCapabilities,
  bookingPaymentEvents,
  bookings,
  interestReplies,
  interests,
  notificationDeliveries,
  recapPhotos,
  rollCallEventsBothSubjects,
} from "@/db/schema/index";
import type { ScrubSectionContext } from "@/features/records/anonymize/context";
import { erasablePhoneDigits, logFuzzyMatch } from "@/features/records/anonymize/names";
import type { ProcessorErasureTargetInput } from "@/features/records/processor-erasure";

export async function scrubBookingRows(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, now, bookingIds, owned, retire } = ctx;
  // Cards can name a merged-away reviewer, so the whole chain is scrubbed.
  const personChain: [string, ...string[]] = [personId, ...ctx.mergedShellIds];
  await rewriteBoardingSnapshotReviewer(tx, shopId, personChain, null);
  // Lock every seat first, so an in-flight boarding cannot insert a snapshot after this scan.
  await tx
    .update(bookings)
    .set({ flySafeAcknowledgedByPersonId: null })
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(bookings.flySafeAcknowledgedByPersonId, personChain),
      ),
    );
  const snapshotSeats = await lockSeatRows(
    tx
      .select({ id: bookings.id })
      .from(bookings)
      // diveday:allow-update-lock: erasure serializes with the roll-call writer before clearing personal snapshots.
      .where(and(eq(bookings.shopId, shopId), inArray(bookings.personId, personChain)))
      .orderBy(asc(bookings.id)),
  );
  if (snapshotSeats.length > 0) {
    await tx
      .update(bookings)
      .set({
        flySafeRecipientSealed: null,
        flySafeRecipientUnknown: false,
        flySafeAcknowledgementFingerprint: null,
        flySafeAcknowledgedAt: null,
        flySafeAcknowledgedByPersonId: null,
      })
      .where(
        and(
          eq(bookings.shopId, shopId),
          inArray(
            bookings.id,
            snapshotSeats.map((seat) => seat.id),
          ),
        ),
      );
    await redactBoardingSnapshots(
      tx,
      shopId,
      snapshotSeats.map((seat) => seat.id),
    );
  }
  if (owned) {
    // A consent stamp from a person who asked to be forgotten is not consent, and the cue would keep
    // greeting an anonymized shell.
    await tx
      .update(bookings)
      .set({
        diveIntent: null,
        // A statement the person made about themselves.
        lastDivedBand: null,
        reEntryAsk: null,
        welcomeSharedAt: null,
        welcomeHello: null,
        // The diver's own statement on the seat.
        runningLateAt: null,
        // An age fact, cleared with the date of birth; the release keeps that a guardian co-signed.
        minorDeclaredAt: null,
        declaredAge: null,
        // "medical" is a health fact and goes; `turnedAwayAt` stays, so the seat never reads "did not arrive".
        turnedAwayReason: null,
        // Prose about this named student. All three columns together, or the attribution check refuses.
        courseNextStep: null,
        courseNextStepAt: null,
        courseNextStepByPersonId: null,
        hotelPickupLocation: null,
        pickupTime: null,
        // Health-adjacent prose about this person.
        dietaryNote: null,
        // Somebody's name (H-20260724-one-person-per-email).
        identityBookedAs: null,
        heldEmergencyContactName: null,
        heldEmergencyContactPhone: null,
        deliveryEmail: null,
      })
      .where(inArray(bookings.id, bookingIds));

    await tx
      .update(bookingCapabilities)
      .set({ revokedAt: now, expiresAt: now })
      .where(
        and(
          inArray(bookingCapabilities.bookingId, bookingIds),
          isNull(bookingCapabilities.revokedAt),
        ),
      );

    // Free text about an unaccounted person (ADR 20260828-a-missing-diver-gets-a-sentence) goes even though the
    // boarding fact stays: this person's bookings and the crew events about them.
    await tx
      .update(rollCallEventsBothSubjects)
      .set({ note: null })
      .where(
        and(
          eq(rollCallEventsBothSubjects.shopId, shopId),
          markKindIs(rollCallEventsBothSubjects, "seat"),
          inArray(rollCallEventsBothSubjects.bookingId, bookingIds),
          isNotNull(rollCallEventsBothSubjects.note),
        ),
      );

    // The reasons one person could not board go; `readiness_status` stays. The shape check allows `blocked`
    // with no list.
    await tx
      .update(rollCallEventsBothSubjects)
      .set({ readinessBlockers: null })
      .where(
        and(
          eq(rollCallEventsBothSubjects.shopId, shopId),
          markKindIs(rollCallEventsBothSubjects, "seat"),
          inArray(rollCallEventsBothSubjects.bookingId, bookingIds),
          isNotNull(rollCallEventsBothSubjects.readinessBlockers),
        ),
      );
    await redactBoardingSnapshots(tx, shopId, bookingIds);

    // `booking_payments` is a view over these entries, so every entry's note goes.
    await tx
      .update(bookingPaymentEvents)
      .set({ note: null })
      .where(
        and(
          eq(bookingPaymentEvents.shopId, shopId),
          inArray(bookingPaymentEvents.bookingId, bookingIds),
          isNotNull(bookingPaymentEvents.note),
        ),
      );

    // Provider bounce text quotes the address.
    await tx
      .update(notificationDeliveries)
      .set({ providerDetail: null, sendError: null })
      .where(
        and(
          eq(notificationDeliveries.shopId, shopId),
          inArray(notificationDeliveries.bookingId, bookingIds),
        ),
      );

    // No skeleton worth keeping once the image is gone.
    const photos = await tx
      .select()
      .from(recapPhotos)
      .where(and(eq(recapPhotos.shopId, shopId), inArray(recapPhotos.bookingId, bookingIds)));
    for (const photo of photos) await retire("recap_photo", photo.imageUrl);
    if (photos.length > 0) {
      await tx.delete(recapPhotos).where(
        inArray(
          recapPhotos.id,
          photos.map((photo) => photo.id),
        ),
      );
    }
  }
  return [];
}

/**
 * The card sighting at the rail stays (ADR 20260802-diver-data-erasure): each card loses only `identifier`
 * and the reviewer's name. The crew credential snapshot is the legal hold's question, untouched.
 */
async function redactBoardingSnapshots(
  tx: AppTransaction,
  shopId: string,
  bookingIds: readonly string[],
): Promise<void> {
  await tx
    .update(rollCallEventsBothSubjects)
    .set({
      certificationSnapshot: sql`(
        select coalesce(jsonb_agg(card || '{"identifier": null, "reviewedByName": null}'::jsonb order by ordinal), '[]'::jsonb)
        from jsonb_array_elements(${rollCallEventsBothSubjects.certificationSnapshot}) with ordinality as item(card, ordinal)
      )`,
    })
    .where(
      and(
        eq(rollCallEventsBothSubjects.shopId, shopId),
        markKindIs(rollCallEventsBothSubjects, "seat"),
        inArray(rollCallEventsBothSubjects.bookingId, [...bookingIds]),
        isNotNull(rollCallEventsBothSubjects.certificationSnapshot),
      ),
    );
}

/**
 * One function with a `scope` branch (ADR 20261017-one-interest-with-a-scope): departure and anytime
 * interests are this person's alone and go whole; date interests are blanked, reached by person, then
 * address, then phone.
 */
export async function scrubInterests(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  await tx
    .delete(interests)
    .where(
      and(
        eq(interests.shopId, shopId),
        eq(interests.personId, personId),
        inArray(interests.scope, ["departure", "anytime"]),
      ),
    );

  // `person_id` stays (it points at an erased row, and lets a replay reach the same rows). `interest` and
  // the dates stay: they name nobody, and `interests_scope_columns` needs `interest`.
  const blankInterest = { name: null, email: null, phone: null, timing: null, message: null };
  const dateInterest = and(eq(interests.shopId, shopId), eq(interests.scope, "date"));
  const reached: string[] = [];

  // 1. `person_id`, snapshotted by `askForDate` when the address matched a live diver at capture. Never
  //    back-filled from a later match: that would erase a bystander's interest.
  const byPerson = await tx
    .update(interests)
    .set(blankInterest)
    .where(and(dateInterest, eq(interests.personId, personId)))
    .returning({ id: interests.id });
  reached.push(...byPerson.map((row) => row.id));

  // 2 and 3: the contact details the diver supplied. The phone match can blank a household member's
  // interest; accepted, owner-gated and logged, and counted on its own.
  if (ctx.email) {
    const byEmail = await tx
      .update(interests)
      .set(blankInterest)
      .where(and(dateInterest, sql`lower(${interests.email}) = ${ctx.email.toLowerCase()}`))
      .returning({ id: interests.id });
    reached.push(...byEmail.map((row) => row.id));
  }
  const interestPhoneDigits = erasablePhoneDigits(ctx.phone);
  if (interestPhoneDigits) {
    // After the address sweep, so the count is the phone's over-reach alone.
    const byPhone = await tx
      .update(interests)
      .set(blankInterest)
      .where(
        and(
          dateInterest,
          sql`regexp_replace(coalesce(${interests.phone}, ''), '\\D', '', 'g') = ${interestPhoneDigits}`,
        ),
      )
      .returning({ id: interests.id });
    logFuzzyMatch(ctx, "date_interest_phone", byPhone.length);
    reached.push(...byPhone.map((row) => row.id));
  }

  // The row keeps that a reply went; the address, words and provider id (a WhatsApp one spells the number) go.
  if (reached.length > 0) {
    await tx
      .update(interestReplies)
      .set({ toAddress: null, body: null, providerMessageId: null })
      .where(and(eq(interestReplies.shopId, shopId), inArray(interestReplies.interestId, reached)));
  }

  // A person-less child copied the stranger's contact snapshot, so it is blanked with its parent.
  if (reached.length > 0) {
    await tx
      .update(interests)
      .set({ name: null, email: null, phone: null })
      .where(
        and(
          eq(interests.shopId, shopId),
          eq(interests.scope, "departure"),
          isNull(interests.personId),
          inArray(interests.parentInterestId, reached),
        ),
      );
  }
  return [];
}
