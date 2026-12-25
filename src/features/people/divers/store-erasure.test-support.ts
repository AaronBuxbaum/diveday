import { and, eq } from "drizzle-orm";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { recordRentalFit } from "@/db/gear/rental-fit";
import { paymentEntries } from "@/db/money/payments";
import { upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { recordActivityRow } from "@/db/platform/operations";
import {
  bookingCapabilities,
  bookingPaymentEvents,
  bookings,
  capabilities,
  courses,
  deals,
  interests,
  internalNotes,
  notificationDeliveries,
  notificationSendQueue,
  orders,
  people,
  peopleWithRemoved,
  priorVisits,
  recapPhotos,
  tripReviews,
} from "@/db/schema/index";
import { seedRollCallEvidence } from "@/db/seed";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import {
  rentalFitSizeText as fitSize,
  rentalFitWeightPreferenceText as fitWeight,
} from "@/lib/gear/rental-fit-text";
import { nowDate, nowMs } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import type { TestShop } from "@/test/db";
import { departureInterest } from "@/test/interests";
import { insertCard, insertInterest, sealAsImportedWaiver } from "@/test/rows";
import { createDiver, editDiver } from "./store";
import { DATE_INTEREST } from "./store.test-support";

export const BLOB = "https://diveday-media.s3.us-east-1.amazonaws.com";
export const erasureNow = new Date("2026-07-18T12:00:00.000Z");

export async function personIdByName(db: AppDb, shopId: string, fullName: string) {
  const [row] = await db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.shopId, shopId), eq(people.fullName, fullName)));
  if (!row) throw new Error(`seed person missing: ${fullName}`);
  return row.id;
}

/** A diver booked on an open departure, and the two staff who act on the seat. */
async function bookElena(db: AppDb, shop: TestShop) {
  const ownerId = await personIdByName(db, shop.id, "Dana Reyes");
  const captainId = await personIdByName(db, shop.id, "Sal Moretti");

  const diver = await createDiver(db, {
    shopId: shop.id,
    fullName: "Erasure Elena",
    email: "elena@example.com",
    phone: "+1 305 555 0142",
  });
  if (!diver) throw new Error("diver insert failed");
  await editDiver(db, {
    shopId: shop.id,
    personId: diver.id,
    fullName: "Erasure Elena",
    email: "elena@example.com",
    phone: "+1 305 555 0142",
    diveInsurance: "DAN #90210",
    dateOfBirth: "1990-04-01",
    emergencyContactName: "Robin Elena",
    emergencyContactPhone: "+1 305 555 0143",
  });
  await db
    .update(peopleWithRemoved)
    .set({ locale: "es-ES" })
    .where(eq(peopleWithRemoved.id, diver.id));

  const [trip] = (await upcomingTripsWithCounts(db, shop.id)).filter((t) => t.booked < t.capacity);
  if (!trip) throw new Error("no open seeded trip");
  const booked = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    personId: diver.id,
  });
  if (!booked.ok) throw new Error(`booking failed: ${booked.reason}`);
  const bookingId = booked.bookingId;
  await db
    .update(bookings)
    .set({ diveIntent: "easing_back", reEntryAsk: "deck_word" })
    .where(eq(bookings.id, bookingId));
  return { db, shop, diver, ownerId, captainId, trip, bookingId };
}

type ElenaSeat = Awaited<ReturnType<typeof bookElena>>;

async function addPromo(seat: ElenaSeat) {
  const { db, shop, ownerId, trip } = seat;
  // A last-minute deal that went out to her, and the recipient log's copy of
  // the address it was sent to. Inserted by hand because
  // `sendLastMinutePromo` would send real messages; the row is what matters.
  const [promo] = await db
    .insert(deals)
    .values({
      shopId: shop.id,
      tripId: trip.id,
      maxRedemptions: 10,
      status: "active",
      discountPercent: 20,
      code: `ERASURE${nowMs()}`,
      expiresAt: new Date("2099-01-01T00:00:00.000Z"),
      recipientCount: 1,
      createdByPersonId: ownerId,
    })
    .returning({ id: deals.id });
  if (!promo) throw new Error("promo insert failed");
  return promo.id;
}

async function signImportedWaiver(seat: ElenaSeat) {
  const { db, shop, bookingId } = seat;
  const issued = await issueWaiverRequest(db, {
    shopId: shop.id,
    bookingId,
    now: erasureNow,
  });
  if (!issued.ok) throw new Error(`waiver issue failed: ${issued.reason}`);
  const completed = await completeWaiver(db, issued.key, {
    signerName: "Erasure Elena",
    agreed: true,
    medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    now: erasureNow,
  });
  if (!completed.ok) throw new Error("waiver completion failed");
  await sealAsImportedWaiver(db, issued.recordId, {
    importedFromLabel: "Old Shop CRM",
    importSourceDocumentUrl: `${BLOB}/waivers/elena-release.pdf`,
    importSourceMedicalDocumentUrl: `${BLOB}/waivers/elena-medical.pdf`,
  });
  return issued.recordId;
}

async function addCardsAndRentalFit(seat: ElenaSeat) {
  const { db, shop, diver } = seat;
  await insertCard(
    db,
    { shopId: shop.id, personId: diver.id },
    {
      reviewedAt: nowDate(),
      reviewedByPersonId: diver.id,
      kind: "level",
      agency: "padi",
      level: "open_water",
      identifier: "PADI-ELENA-1",
      reviewNote: "Checked against Elena's PADI portal record",
      importedFromLabel: "Old Shop CRM",
      status: "verified",
    },
  );
  await insertCard(
    db,
    { shopId: shop.id, personId: diver.id },
    {
      reviewedAt: nowDate(),
      reviewedByPersonId: diver.id,
      kind: "specialty",
      agency: "padi",
      specialty: "deep",
      identifier: "PADI-ELENA-1",
      reviewNote: "Elena shared her digital certification record",
      status: "verified",
    },
  );
  await insertCard(
    db,
    { shopId: shop.id, personId: diver.id },
    {
      reviewedAt: nowDate(),
      reviewedByPersonId: diver.id,
      kind: "nitrox",
      agency: "padi",
      identifier: "PADI-ELENA-N1",
      reviewNote: "Elena's nitrox ticket sighted",
      status: "verified",
    },
  );

  await recordRentalFit(db, {
    shopId: shop.id,
    personId: diver.id,
    rentsBcd: true,
    rentsRegulator: true,
    rentsWetsuit: true,
    rentsMask: false,
    rentsFins: true,
    rentsWeights: true,
    rentsDiveComputer: false,
    rentsGopro: false,
    rentsDrysuit: false,
    rentsHood: false,
    rentsGloves: false,
    rentsTorch: false,
    rentsSmb: false,
    bcdSize: fitSize.parse("M"),
    wetsuitSize: fitSize.parse("3 mm / M"),
    bootSize: fitSize.parse("9"),
    finSize: fitSize.parse("L"),
    weightPreference: fitWeight.parse("12 lb"),
    note: "Elena prefers a longer hose",
  });
}

async function addDayHistory(seat: ElenaSeat) {
  const { db, shop, diver, ownerId, captainId, trip, bookingId } = seat;
  await db.insert(internalNotes).values({
    shopId: shop.id,
    personId: diver.id,
    bookingId,
    body: "Elena mentioned a shoulder injury at the counter",
    createdByPersonId: ownerId,
  });
  await recordActivityRow(db, {
    shopId: shop.id,
    tripId: trip.id,
    bookingId,
    actorPersonId: captainId,
    code: "counter_check_in",
    params: { diver: "Erasure Elena" },
    occurredAt: erasureNow,
  });
  // A note attached to the *diver* rather than a booking writes an event
  // with a null booking_id (src/db/platform/operations.ts) — the case a purely
  // booking-scoped sweep silently misses.
  await recordActivityRow(db, {
    shopId: shop.id,
    tripId: trip.id,
    bookingId: null,
    actorPersonId: ownerId,
    code: "note_added",
    params: { actor: "Dana Reyes", diver: "Erasure Elena" },
    occurredAt: erasureNow,
  });
  await seedRollCallEvidence(db, {
    shopId: shop.id,
    tripId: trip.id,
    bookingId,
    recordedByPersonId: captainId,
    status: "boarded",
    occurredAt: erasureNow,
  });
  await db.insert(bookingPaymentEvents).values(
    paymentEntries({
      shopId: shop.id,
      currency: "usd",
      bookingId,
      status: "paid",
      amountCents: 13000,
      note: "Elena paid cash at the counter",
    }),
  );
  await db.insert(priorVisits).values({
    shopId: shop.id,
    personId: diver.id,
    visitedOn: "2024-06-01",
    title: "Elena — two-tank Molasses Reef",
    statusLabel: "Completed",
    amountLabel: "$180.00",
    sourceLabel: "Old Shop CRM",
    sourceReference: "ORD-ELENA-77",
    dedupeKey: "ORD-ELENA-77",
    importedAt: erasureNow,
  });
  await db.insert(tripReviews).values({
    shopId: shop.id,
    bookingId,
    tripId: trip.id,
    personId: diver.id,
    rating: 5,
    comment: "Elena here — Sal was wonderful, ask for him by name!",
    publishedAt: erasureNow,
  });
}

async function addPaidOrderAndPhoto(seat: ElenaSeat) {
  const { db, shop, diver, ownerId, trip, bookingId } = seat;
  // The connected account the orders below were created on. A real order can
  // only exist on one, and the processor erasure re-proves the account still
  // belongs to this shop before it fires a delete at it — so a fixture that
  // skipped this would be testing a shop whose orders name somebody else's
  // Stripe account.
  await upsertShopStripeAccount(db, shop.id, "acct_test");
  await db.insert(orders).values({
    shopId: shop.id,
    currency: "usd",
    bookingId,
    personId: diver.id,
    createdByPersonId: ownerId,
    status: "paid",
    paidAt: nowDate(),
    totalCents: 13000,
    stripeAccountId: "acct_test",
    stripeCustomerId: "cus_elena",
    stripeInvoiceId: "in_elena",
    hostedInvoiceUrl: "https://invoice.stripe.com/i/acct_test/elena",
    invoicePdfUrl: "https://invoice.stripe.com/i/acct_test/elena.pdf",
  });
  await db.insert(recapPhotos).values({
    shopId: shop.id,
    bookingId,
    tripId: trip.id,
    imageUrl: `${BLOB}/recap/elena-1.jpg`,
    caption: "Elena and a turtle",
  });
}

async function addSentAndQueuedMail(seat: ElenaSeat) {
  const { db, shop, bookingId } = seat;
  await db.insert(notificationDeliveries).values({
    shopId: shop.id,
    bookingId,
    kind: "waiver_request",
    status: "failed",
    providerDetail: "550 5.1.1 elena@example.com: recipient rejected",
    sendError: "bounce for elena@example.com",
    attemptedAt: erasureNow,
  });
  // A second send of the same link is its own row, quoting
  // the same address the row above does.
  await db.insert(notificationDeliveries).values({
    shopId: shop.id,
    bookingId,
    kind: "waiver_request",
    status: "failed",
    sendErrorCode: "bounced",
    sendError: "bounce for elena@example.com",
    attemptedAt: erasureNow,
  });
  await db.insert(notificationSendQueue).values([
    {
      shopId: shop.id,
      idempotencyKey: "erasure-elena-by-address",
      // The payload is sealed and unreadable to a sweep, so the erasure
      // matches on the handles beside it. Cased differently on
      // purpose: the match lowercases both sides.
      recipientEmail: "Elena@example.com",
      bookingId: "00000000-0000-4000-8000-0000000000aa",
      payloadSealed: "v1.sealed-trip-recap",
      nextAttemptAt: erasureNow,
    },
    {
      shopId: shop.id,
      idempotencyKey: "erasure-elena-by-booking",
      // Addressed to somebody else entirely — this row goes because the
      // booking is hers, which is the second handle.
      recipientEmail: "someone-else@example.com",
      bookingId,
      payloadSealed: "v1.sealed-waiver-request",
      nextAttemptAt: erasureNow,
    },
    {
      shopId: shop.id,
      idempotencyKey: "erasure-elena-by-subject",
      // **A `interest_received`**: addressed to the shop's own front desk, about
      // her, with no booking — a public interest is written before any seat is.
      recipientEmail: "desk@blue-mantis.example",
      subjectEmail: "ELENA@example.com",
      bookingId: null,
      payloadSealed: "v1.sealed-course-inquiry",
      nextAttemptAt: erasureNow,
    },
    {
      shopId: shop.id,
      idempotencyKey: "erasure-elena-by-subject-phone",
      // **The interest that left a number and no address.** The public composer
      // takes one or the other, so this row carries her name, her number and
      // her message and no address handle at all — the hole the first
      // version of this fix shipped.
      recipientEmail: "desk@blue-mantis.example",
      subjectEmail: null,
      // As typed into the public composer, not as stored on the record — see
      // the course inquiry below, which carries the same spelling.
      subjectPhone: "+1 305 555 0142",
      bookingId: null,
      payloadSealed: "v1.sealed-course-inquiry",
      nextAttemptAt: erasureNow,
    },
    {
      shopId: shop.id,
      idempotencyKey: "erasure-someone-else-entirely",
      // The control. Neither handle is hers, so this row must survive — an
      // erasure that emptied the shop's whole queue would pass every
      // assertion above and be a very different bug.
      recipientEmail: "desk@blue-mantis.example",
      subjectEmail: "another-diver@example.com",
      subjectPhone: "+1 305 555 9999",
      bookingId: null,
      payloadSealed: "v1.sealed-course-inquiry",
      nextAttemptAt: erasureNow,
    },
  ]);
}

async function addLinksAndInterests(seat: ElenaSeat, promoId: string) {
  const { db, shop, diver, trip, bookingId } = seat;
  await db.insert(capabilities).values({
    shopId: shop.id,
    personId: diver.id,
    purpose: "calendar_assignments",
    oneLive: true,
    tokenHash: "elena-feed-hash",
  });
  await db.insert(bookingCapabilities).values({
    shopId: shop.id,
    bookingId,
    purpose: "readiness",
    keyVersion: 1,
    expiresAt: new Date(erasureNow.getTime() + 86_400_000),
  });
  await insertInterest(
    db,
    departureInterest({ shopId: shop.id, tripId: trip.id, personId: diver.id }),
  );
  const listInterest = await insertInterest(db, {
    shopId: shop.id,
    scope: "anytime",
    askedBy: "diver",
    personId: diver.id,
  });
  // The deal went out on her departure row, copied from her last-minute interest.
  await db
    .update(interests)
    .set({ promoId, parentInterestId: listInterest.id, offeredAt: erasureNow })
    .where(and(eq(interests.personId, diver.id), eq(interests.scope, "departure")));
  await db.insert(capabilities).values({
    purpose: "interest_unsubscribe",
    shopId: shop.id,
    interestId: listInterest.id,
    tokenHash: "elena-unsub-hash",
  });
  await db.insert(capabilities).values({
    purpose: "courtesy_email_unsubscribe",
    shopId: shop.id,
    personId: diver.id,
    tokenHash: "elena-courtesy-hash",
  });
  const [course] = await db.select().from(courses).where(eq(courses.shopId, shop.id)).limit(1);
  if (!course) throw new Error("seed course missing");
  // Held by id, not by any of its own text: the sweep blanks every free-text
  // column on this row, so after erasure there is nothing left on it to
  // recognise it by.
  const elenaInquiry = await insertInterest(db, {
    shopId: shop.id,
    ...DATE_INTEREST,
    courseId: course.id,
    name: "Erasure Elena",
    email: "ELENA@example.com",
    // Spelt the way a diver types it into the public composer, which is
    // *not* the E.164 now on her record. The erasure sweeps
    // compare digits for exactly this reason; a string comparison would
    // leave this interest standing and read green.
    phone: "+1 305 555 0142",
    experienceLevel: "certified",
    timing: "any weekend in September",
    // i18n-exempt: what the fixture diver typed into the inquiry form
    message: "Elena here — is the advanced course running?",
  });
  return elenaInquiry.id;
}

/** A diver with a row in every table the sweep touches. */
export async function erasableDiverIn({ db, shop }: { db: AppDb; shop: TestShop }) {
  const seat = await bookElena(db, shop);
  const promoId = await addPromo(seat);
  const waiverId = await signImportedWaiver(seat);
  await addCardsAndRentalFit(seat);
  await addDayHistory(seat);
  await addPaidOrderAndPhoto(seat);
  await addSentAndQueuedMail(seat);
  const elenaInquiryId = await addLinksAndInterests(seat, promoId);
  return { ...seat, waiverId, elenaInquiryId };
}
