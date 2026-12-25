import { eq } from "drizzle-orm";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { AppDb } from "@/db/client";
import { recordRentalFitNote } from "@/db/gear/rental-fit";
import { assessMerge, medicalFlags } from "@/db/people/diver-merge-assess";
import { getDiverMergePreview, listDiverMergeCandidates } from "@/db/people/diver-merge-preview";
import {
  makeRoomForSingletons,
  mergeInterests,
  repointDiverHistory,
  retireMergedPhoto,
  revokeTransferredSeatLinks,
} from "@/db/people/diver-merge-repoint";
import {
  createPerson,
  findOrCreatePerson,
  getMergedIntoPersonId,
  survivingPersonNames,
} from "@/db/people/people";
import {
  personClashesAfterMove,
  personClashesByTrip,
  seatClashesAfterMove,
} from "@/db/people/person-clashes";
import { storedPhone } from "@/db/people/person-phone";
import { privatePersonPhotoUploads, shops } from "@/db/schema";
import { toEmail } from "@/lib/people/email";
import { ensureRoles, insertBooking, insertInterest, insertPerson, insertTrip } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";
import { insertPendingRecord, referralFields } from "./waivers-rows";

const PORTRAIT = "https://diveday-media.s3.us-east-1.amazonaws.com/people/twin.jpg";

async function twins(db: AppDb, a: ShopA) {
  const twin = { fullName: "Twin Diver", phone: "+13055550111" };
  const source = await insertPerson(db, a.shopId, { ...twin, email: "twin.one@example.com" });
  const survivor = await insertPerson(db, a.shopId, { ...twin, email: "twin.two@example.com" });
  const shell = await insertPerson(db, a.shopId, {
    fullName: "Merged Shell",
    mergedIntoPersonId: survivor.id,
    deletedAt: a.now,
    mergedAt: a.now,
    mergedByPersonId: a.staffId,
  });
  for (const person of [source, survivor]) {
    await recordRentalFitNote(db, { shopId: a.shopId, personId: person.id, note: "Long hose" });
    await insertInterest(db, { shopId: a.shopId, scope: "anytime", personId: person.id });
  }
  const trip = await insertTrip(db, a.shopId, { title: "Twin reef" });
  const booking = await insertBooking(db, {
    shopId: a.shopId,
    tripId: trip.id,
    personId: source.id,
  });
  const link = await issueBookingCapability(db, {
    shopId: a.shopId,
    bookingId: booking.id,
    purpose: "readiness",
  });
  if (!link) throw new Error("no seat link was issued");
  await db
    .insert(privatePersonPhotoUploads)
    .values({ url: PORTRAIT, shopId: a.shopId, personId: source.id, state: "active" });
  return { sourceId: source.id, survivorId: survivor.id, shellId: shell.id };
}

async function doubleBooked(db: AppDb, a: ShopA) {
  const diver = await insertPerson(db, a.shopId, { fullName: "Twice Booked" });
  const startsAt = new Date(a.now.getTime() + 9 * 86_400_000);
  const trip = await insertTrip(db, a.shopId, { title: "Morning wall", startsAt });
  const other = await insertTrip(db, a.shopId, { title: "Morning wreck", startsAt });
  const booking = await insertBooking(db, {
    shopId: a.shopId,
    tripId: trip.id,
    personId: diver.id,
  });
  await insertBooking(db, { shopId: a.shopId, tripId: other.id, personId: diver.id });
  return { personId: diver.id, tripId: trip.id, bookingId: booking.id };
}

async function seatedTogether(db: AppDb, a: ShopA) {
  const trip = await insertTrip(db, a.shopId, { title: "Shared reef" });
  const source = await insertPerson(db, a.shopId, { fullName: "Seated One" });
  const survivor = await insertPerson(db, a.shopId, { fullName: "Seated Two" });
  for (const person of [source, survivor]) {
    await ensureRoles(db, person.id, "diver");
    await insertBooking(db, { shopId: a.shopId, tripId: trip.id, personId: person.id });
  }
  await insertPendingRecord(db, a, source.id, referralFields(a.now));
  return { source, survivor };
}

export const PEOPLE_SCENES: readonly Scene[] = [
  scene(seatedTogether, ({ shopId }, { source, survivor }) => [
    call(assessMerge, shopId, source, survivor),
    call(medicalFlags, shopId, source.id),
  ]),
  scene(twins, ({ shopId }, held) => {
    const pair = { shopId, fromPersonId: held.sourceId, toPersonId: held.survivorId };
    return [
      call(listDiverMergeCandidates, shopId, held.sourceId),
      call(getDiverMergePreview, {
        shopId,
        personId: held.sourceId,
        survivorId: held.survivorId,
      }),
      call(getMergedIntoPersonId, shopId, held.shellId),
      call(survivingPersonNames, shopId, [held.shellId]),
      call(retireMergedPhoto, shopId, held.sourceId, PORTRAIT),
      call(makeRoomForSingletons, { ...pair, sourceSizesChosen: true }),
      call(mergeInterests, pair),
      call(revokeTransferredSeatLinks, shopId, held.sourceId),
    ];
  }),
  scene(doubleBooked, ({ shopId }, held, a) => [
    call(repointDiverHistory, {
      shopId,
      fromPersonId: held.personId,
      toPersonId: a.staffId,
      seatsLeftBehind: [],
    }),
  ]),
  scene(
    async (db, a) => {
      await db.update(shops).set({ addressCountry: "GB" }).where(eq(shops.id, a.shopId));
    },
    ({ shopId }) => [call(storedPhone, shopId, "020 7946 0958")],
  ),
  scene(doubleBooked, ({ shopId, now }, held) => [
    call(personClashesByTrip, shopId, [held.tripId], now),
    call(personClashesAfterMove, { shopId, tripId: held.tripId, personId: held.personId, now }),
    call(seatClashesAfterMove, {
      shopId,
      tripId: held.tripId,
      bookingId: held.bookingId,
      now,
    }),
    call(createPerson, {
      shopId,
      fullName: "Walked In",
      email: null,
      phone: null,
      origin: "counter",
    }),
    call(findOrCreatePerson, {
      shopId,
      fullName: "Walked Up",
      email: toEmail("walked.up@example.com"),
      origin: "counter",
    }),
  ]),
];
