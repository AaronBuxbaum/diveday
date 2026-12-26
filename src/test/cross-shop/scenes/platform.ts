import { eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  deleteDiverNote,
  deleteInternalNote,
  listBookingNotes,
  listDiverNotesForTrip,
  listDiverRecordNotes,
  restoreDiverNote,
  restoreInternalNote,
} from "@/db/platform/internal-notes";
import {
  queueAndAttemptMediaDeletion,
  queueMediaDeletion,
  retryMediaDeletion,
} from "@/db/platform/media-deletions";
import {
  listTripActivity,
  pagedDiverActivity,
  recordDeskLine,
  recordScheduledBackupMedicalAnswers,
  recordSeatChange,
  recordTripActivity,
} from "@/db/platform/operations";
import { listOwedSeatRefunds, listUnfinished, readUnfinished } from "@/db/platform/unfinished";
import { internalNotes, tripsWithDeleted } from "@/db/schema";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { setBookingPayment } from "@/test/seat-payment";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";

const PHOTO = "https://diveday-media.s3.us-east-1.amazonaws.com/recap/swept.jpg";
const deleted = async () => ({ ok: true as const });

async function noted(db: AppDb, a: ShopA) {
  const diver = await insertPerson(db, a.shopId, { fullName: "Noted Diver" });
  const trip = await insertTrip(db, a.shopId, { title: "Noted reef" });
  const booking = await insertBooking(db, {
    shopId: a.shopId,
    tripId: trip.id,
    personId: diver.id,
  });
  const note = async (over: Partial<typeof internalNotes.$inferInsert>) => {
    const [written] = await db
      .insert(internalNotes)
      .values({
        shopId: a.shopId,
        personId: diver.id,
        body: "Prefers the early boat.",
        createdByPersonId: a.staffId,
        ...over,
      })
      .returning({ id: internalNotes.id });
    if (!written) throw new Error("no note was written");
    return written.id;
  };
  const gone = { deletedAt: a.now, deletedByPersonId: a.staffId };
  const seatNoteId = await note({ bookingId: booking.id });
  const goneSeatNoteId = await note({ bookingId: booking.id, ...gone });
  const diverNoteId = await note({});
  const goneDiverNoteId = await note(gone);
  await db.transaction((tx) =>
    recordTripActivity(tx, {
      shopId: a.shopId,
      tripId: trip.id,
      actorPersonId: a.staffId,
      bookingId: booking.id,
      subjectPersonId: diver.id,
      entry: { code: "identity_confirmed", diver: "Noted Diver" },
    }),
  );
  const queued = await queueMediaDeletion(db, {
    shopId: a.shopId,
    kind: "recap_photo",
    url: PHOTO,
  });
  if (!queued) throw new Error("no media deletion was queued");
  return {
    personId: diver.id,
    tripId: trip.id,
    bookingId: booking.id,
    seatNoteId,
    goneSeatNoteId,
    diverNoteId,
    goneDiverNoteId,
    attemptId: queued.id,
  };
}

async function owed(db: AppDb, a: ShopA) {
  const diver = await insertPerson(db, a.shopId, { fullName: "Owed Diver" });
  const trip = await insertTrip(db, a.shopId, { title: "Owed reef" });
  const booking = await insertBooking(db, {
    shopId: a.shopId,
    tripId: trip.id,
    personId: diver.id,
  });
  await setBookingPayment(db, {
    shopId: a.shopId,
    bookingId: booking.id,
    status: "paid",
    amountCents: 12_300,
    currency: "usd",
    provider: "stripe",
    providerRef: "cs_swept_owed",
  });
  await db
    .update(tripsWithDeleted)
    .set({ status: "cancelled", cancelledAt: new Date(a.now.getTime() - 3 * 86_400_000) })
    .where(eq(tripsWithDeleted.id, trip.id));
}

export const PLATFORM_SCENES: readonly Scene[] = [
  scene(noted, ({ shopId, staffId }, held, a) => {
    const onTrip = { shopId, tripId: held.tripId, actorPersonId: staffId };
    const onDiver = { shopId, personId: held.personId, actorPersonId: staffId };
    return [
      call(deleteInternalNote, { ...onTrip, noteId: held.seatNoteId }),
      call(restoreInternalNote, { ...onTrip, noteId: held.goneSeatNoteId }),
      call(deleteDiverNote, { ...onDiver, noteId: held.diverNoteId }),
      call(restoreDiverNote, { ...onDiver, noteId: held.goneDiverNoteId }),
      call(listBookingNotes, shopId, held.tripId),
      call(listDiverRecordNotes, shopId, held.personId),
      call(listDiverNotesForTrip, shopId, held.tripId),
      call(listTripActivity, shopId, held.tripId),
      call(pagedDiverActivity, shopId, held.personId),
      call(recordDeskLine, {
        ...onTrip,
        code: "desk_gear_changed",
        bookingId: held.bookingId,
        subjectPersonId: held.personId,
      }),
      call(recordTripActivity, {
        ...onTrip,
        bookingId: held.bookingId,
        subjectPersonId: held.personId,
        entry: { code: "identity_confirmed", diver: "Noted Diver" },
      }),
      call(recordSeatChange, { ...onTrip, bookingId: held.bookingId, code: "booking_removed" }),
      call(recordScheduledBackupMedicalAnswers, {
        shopId,
        personIds: [a.personId],
        deliveryId: "swept-backup",
      }),
      call(queueMediaDeletion, {
        shopId,
        kind: "recap_photo",
        url: PHOTO,
        personId: held.personId,
      }),
      call(
        queueAndAttemptMediaDeletion,
        { shopId, kind: "recap_photo", url: PHOTO, personId: held.personId },
        deleted,
      ),
      call(retryMediaDeletion, shopId, held.attemptId, deleted),
      call(listUnfinished, shopId, "media_deletion", { olderThan: null }),
      call(readUnfinished, shopId, {
        media_deletion: { olderThan: null },
        payment_operation: { olderThan: null },
        processor_erasure: { olderThan: null },
        shop_cancellation_refund: { olderThan: null },
        owed_cancellation_refund: { olderThan: null },
        failed_refund: { olderThan: null },
      }),
    ];
  }),
  scene(owed, ({ shopId, now }) => [call(listOwedSeatRefunds, shopId, now)]),
];
