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

/** The erasure's "booking-scoped rows" sweep. */
export async function scrubBookingRows(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, now, bookingIds, owned, retire } = ctx;
  // A reviewer can be erased even when they held no seat on these departures.
  // Cards can still name a merged-away reviewer, including captures created
  // after the merge, so scrub the entire chain just as the person sweep does.
  const personChain: [string, ...string[]] = [personId, ...ctx.mergedShellIds];
  await rewriteBoardingSnapshotReviewer(tx, shopId, personChain, null);
  // A duplicate cancelled seat can remain on a merged-away person. Lock every
  // seat first, so an in-flight boarding cannot insert a snapshot after this
  // erasure scans the event table.
  // Preserve the acknowledgement while removing the erased staff member's identity.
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
    // `welcomeSharedAt` is a consent stamp, not a fact about the seat: the
    // diver said this departure's crew may know it is a first trip or a long
    // return. Two reasons it cannot outlive them. Consent
    // given by a person who has asked to be forgotten is not consent any more.
    // And the cue derives its words at read from this diver's *booking
    // history*, so a stamp left behind keeps the manifest greeting an
    // anonymized shell by name-shaped implication — "first trip with us" —
    // about somebody who is no longer there to have a first trip.
    await tx
      .update(bookings)
      .set({
        diveIntent: null,
        // The diver's own answer to "when did you last dive?".
        // It is a statement a person made about themselves, and after an
        // erasure there is no person it belongs to. Its two nearest neighbours
        // on this row both cite it by name in their own docblocks as the same
        // kind of value, and both have always been cleared — leaving this one
        // behind was the asymmetry, not a decision.
        lastDivedBand: null,
        reEntryAsk: null,
        welcomeSharedAt: null,
        welcomeHello: null,
        // "Running late" (J3) is the diver's own statement on the seat.
        runningLateAt: null,
        // The booker's "Under 18" is an age fact about this person, cleared
        // with their date of birth. The release keeps the fact that a guardian
        // co-signed, which is the evidence; this only said why it was asked.
        minorDeclaredAt: null,
        declaredAge: null,
        // Why the desk turned them away is a category, but "medical" is still a
        // health fact about this person; it goes with them. *That* the desk
        // turned them away stays (`turnedAwayAt`, untouched here), so the
        // released seat never reads "did not arrive" afterwards (layer 3
        // review, dde-2 #4); it is the shop's own record, like the status.
        turnedAwayReason: null,
        // The instructor's next step is prose about this named student — "book
        // your deep dive with Marcus before the card arrives" — so it goes
        // with them. All three columns together, or the
        // attribution check refuses the update.
        courseNextStep: null,
        courseNextStepAt: null,
        courseNextStepByPersonId: null,
        hotelPickupLocation: null,
        pickupTime: null,
        // Their lunch preference is health-adjacent prose about
        // this person, typed for one boat's galley.
        dietaryNote: null,
        // The name a held seat was booked under (H-20260724-one-person-per-email) is somebody's name, and
        // after an erasure no one is left to ask whether it was them.
        identityBookedAs: null,
        // The contact the desk recorded for the person on a held seat
        // names somebody and their number.
        heldEmergencyContactName: null,
        heldEmergencyContactPhone: null,
        // The shared inbox a seat was mailed at is how to reach this person.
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

    // The roll-call note is free text a crew member typed at the rail about a
    // person who was unaccounted for (ADR
    // 20260828-a-missing-diver-gets-a-sentence), so an erasure has to take it
    // even though the row it sits on is a boarding fact that stays. Both
    // halves of the head count: this person's own bookings, and — since a crew
    // member is a person who can be erased too — the crew events about them.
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

    // The blockers a `boarded` event kept (ADR 20261015-roll-call-records-
    // readiness) are the reasons one person could not board: a
    // physician's review, a missing card. They are about the person, so they go
    // with the note; `readiness_status` stays, saying only that this count was
    // made while blocked. The shape check allows a `blocked` status with no list.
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

    // A booking's payment state is its newest entry (`booking_payments` is a
    // view over this table), so scrubbing the entries scrubs the
    // current state too. Every entry carries the note its write stated, so
    // all of them go, not just the newest.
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

    // Provider bounce text quotes the address it failed to reach. Every send
    // is its own row, so this scrubs the whole trail.
    await tx
      .update(notificationDeliveries)
      .set({ providerDetail: null, sendError: null })
      .where(
        and(
          eq(notificationDeliveries.shopId, shopId),
          inArray(notificationDeliveries.bookingId, bookingIds),
        ),
      );

    // A photograph of the diver. There is no skeleton worth keeping once the
    // image is gone, so the row goes with it.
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
 * **The card sighting at the rail stays; the number and the reviewer go**.
 * A boarding mark's captured snapshot is the shop's proof that
 * somebody looked at this diver's card before the boat left, and ADR
 * 20260802-diver-data-erasure keeps that sighting: agency, level, status and
 * when it was reviewed. Nulling the whole snapshot made an incident export
 * read "card evidence unavailable", as if nobody had checked. So each card
 * loses only `identifier` and the reviewer's name, the way
 * `scrubCertificationEvidence` treats `cards`; the capture times, the reviewer
 * pointer and everything else stand. The crew credential snapshot is a
 * different question (the legal hold) and is not touched here.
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
 * The erasure's "interests" sweep: **one function with a `scope` branch** (ADR
 * 20261017-one-interest-with-a-scope, R4), because the two modes live in one table.
 *
 * - **Departure and anytime interests** are a live intention of this person's alone
 *   (a wait-list place, a "tell me if something opens"), so the row goes whole.
 * - **Date interests** are a stranger's form that may live on a name and an address
 *   with no person at all, so they are blanked, not deleted, and reached by
 *   person, then address, then phone.
 */
export async function scrubInterests(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  // The scope branch: these rows have nothing worth keeping once the person is gone.
  await tx
    .delete(interests)
    .where(
      and(
        eq(interests.shopId, shopId),
        eq(interests.personId, personId),
        inArray(interests.scope, ["departure", "anytime"]),
      ),
    );

  // Three statements for the date scope, strongest handle first. `person_id` is
  // deliberately left in place on every one of them: it points at a row that is
  // itself already erased, so it discloses nothing, and keeping it makes a
  // replayed erasure reach the same interests a second time.
  //
  // `interest` and the two date columns are deliberately *not* blanked. They
  // hold what the request was about and which days it asked for — no identity,
  // nothing that reaches back to a person once the name, address, phone, timing
  // prose and message above them are gone — and `interest` is what keeps a
  // course-less row legal at all (`interests_scope_columns`): blanking it would turn
  // an erasure into a constraint violation.
  const blankInterest = { name: null, email: null, phone: null, timing: null, message: null };
  const dateInterest = and(eq(interests.shopId, shopId), eq(interests.scope, "date"));
  const reached: string[] = [];

  // 1. `person_id`, when the interest carries one. A public interest is still written
  //    before any person may exist, so the column stays nullable — but when the
  //    address on the form matched a live diver of this shop at capture time,
  //    `askForDate` (src/db/bookings/interests.ts) snapshotted the link, and that snapshot is
  //    an exact foreign key rather than a match against whatever the two rows
  //    happen to say today. It is the one handle that survives the diver
  //    changing their email afterwards, which the address sweep below cannot.
  //
  //    An interest written with no email, or with an address no diver of this shop
  //    held at the time, still has no link and is still reachable only by the
  //    two fuzzy handles after it. That residual is narrower than it was, not
  //    closed: see the ADR. Nothing back-fills this column from a later match —
  //    a link inferred after the fact would erase a bystander's interest.
  const byPerson = await tx
    .update(interests)
    .set(blankInterest)
    .where(and(dateInterest, eq(interests.personId, personId)))
    .returning({ id: interests.id });
  reached.push(...byPerson.map((row) => row.id));

  // 2 and 3 match on the contact details the diver themselves supplied, for the
  // interests statement 1 cannot reach.
  //
  // Split into two statements so the phone predicate can be counted on its
  // own. It is the fuzzier of the two by a distance: a household or family
  // number is genuinely shared, so this can blank a partner's or a child's
  // interest — name, message and all — and there is no way to tell from the row.
  // It is not tightened (to "…and the interest carries no email", say) because
  // that would drop the real case it exists for: the diver who used a
  // different address on the public form than the one on their record. The
  // over-reach is accepted, owner-gated, and logged.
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
    // Runs after the address sweep, so the count is the rows the number
    // reached that the address did not — the over-reach, isolated.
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

  // A reply the shop sent from the Requests page holds the same
  // stranger's address and a sentence written to them. The row keeps that a
  // reply went, when and by whom; the address, the words and the provider's id
  // (a WhatsApp one spells the number) go.
  if (reached.length > 0) {
    await tx
      .update(interestReplies)
      .set({ toAddress: null, body: null, providerMessageId: null })
      .where(and(eq(interestReplies.shopId, shopId), inArray(interestReplies.interestId, reached)));
  }

  // A date interest attached to a departure left a person-less child that copied the
  // contact snapshot. It is the same stranger's details, so it is blanked with
  // its parent; a child that carries a person is already gone above.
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
