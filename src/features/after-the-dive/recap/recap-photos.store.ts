import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { allOf } from "@/db/platform/conditions";
import { queueAndAttemptMediaDeletion } from "@/db/platform/media-deletions";
import {
  bookings,
  includingRemoved,
  peopleWithRemoved,
  recapPhotos,
  shops,
  tripRecapPhotos,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { isStaff } from "@/lib/accounts/authz";
import { firstNameOf } from "@/lib/people/person-name";
import { nowDate } from "@/lib/time/clock";
import { bookingsLeftAtTheDock } from "./recap-dock.store";
import { hasSentTripRecap } from "./recap-send.store";
import {
  MAX_CREW_RECAP_PHOTOS_PER_TRIP,
  MAX_RECAP_CAPTION_LENGTH,
  MAX_RECAP_PHOTOS_PER_BOOKING,
  type RecapPhotoView,
} from "./recap-types";

/**
 * A shared photo shows only to the sharer's own boat, and only while their seat
 * is one a recap would show (ADR 20261016-shared-boat-photos).
 */
export async function listRecapPhotosForBooking(
  db: AppDb,
  {
    shopId,
    bookingId,
    tripId,
    leftAtDock,
  }: { shopId: string; bookingId: string; tripId?: string; leftAtDock?: Promise<Set<string>> },
): Promise<RecapPhotoView[]> {
  const [diverRows, crewRows] = await Promise.all([
    db
      .select({
        id: recapPhotos.id,
        bookingId: recapPhotos.bookingId,
        imageUrl: recapPhotos.imageUrl,
        caption: recapPhotos.caption,
        sharedWithBoatAt: recapPhotos.sharedWithBoatAt,
        createdAt: recapPhotos.createdAt,
        sharerName: peopleWithRemoved.fullName,
      })
      .from(recapPhotos)
      .innerJoin(
        bookings,
        and(eq(bookings.id, recapPhotos.bookingId), eq(bookings.shopId, recapPhotos.shopId)),
      )
      .innerJoin(
        includingRemoved(peopleWithRemoved),
        and(eq(peopleWithRemoved.id, bookings.personId), eq(peopleWithRemoved.shopId, shopId)),
      )
      .where(
        and(
          eq(recapPhotos.shopId, shopId),
          tripId
            ? or(eq(recapPhotos.bookingId, bookingId), boatShares(tripId, bookingId))
            : eq(recapPhotos.bookingId, bookingId),
        ),
      )
      .orderBy(desc(recapPhotos.createdAt), asc(recapPhotos.imageUrl), asc(recapPhotos.id)),
    tripId
      ? db
          .select({
            id: tripRecapPhotos.id,
            imageUrl: tripRecapPhotos.imageUrl,
            createdAt: tripRecapPhotos.createdAt,
          })
          .from(tripRecapPhotos)
          .where(and(eq(tripRecapPhotos.shopId, shopId), eq(tripRecapPhotos.tripId, tripId)))
          .orderBy(
            desc(tripRecapPhotos.createdAt),
            asc(tripRecapPhotos.imageUrl),
            asc(tripRecapPhotos.id),
          )
      : Promise.resolve([]),
  ]);
  const own = diverRows.filter((row) => row.bookingId === bookingId);
  const shared = diverRows.filter((row) => row.bookingId !== bookingId);
  // A seat left at the dock is off the boat (ADR 20261016-shared-boat-photos
  // §3), asked only when somebody shared anything at all.
  const ashore =
    shared.length > 0 && tripId
      ? await (leftAtDock ??
          bookingsLeftAtTheDock(
            db,
            [...new Set(shared.map((row) => row.bookingId))].map((id) => ({
              booking: { id },
              shop: { id: shopId },
              trip: { id: tripId },
            })),
          ))
      : new Set<string>();
  return [
    ...own.map(({ id, imageUrl, caption, sharedWithBoatAt, createdAt }) =>
      sharedWithBoatAt
        ? { id, imageUrl, caption, createdAt, sharedWithBoat: true }
        : { id, imageUrl, caption, createdAt },
    ),
    ...crewRows.map((photo) => ({ ...photo, caption: null })),
    ...shared
      .filter((row) => !ashore.has(row.bookingId))
      .map(({ id, imageUrl, caption, createdAt, sharerName }) => ({
        id,
        imageUrl,
        caption,
        createdAt,
        sharedBy: firstNameOf(sharerName, sharerName),
      })),
  ]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map(({ createdAt: _createdAt, ...photo }) => photo);
}

/**
 * Not held: its holder may not be the person whose name it would carry. A seat
 * left at the dock is dropped after the read (ADR 20261016-shared-boat-photos §3).
 */
function boatShares(tripId: string, bookingId: string): SQL {
  return allOf(
    eq(recapPhotos.tripId, tripId),
    eq(bookings.tripId, tripId),
    ne(recapPhotos.bookingId, bookingId),
    isNotNull(recapPhotos.sharedWithBoatAt),
    notInArray(bookings.status, ["cancelled", "no_show"]),
    isNull(bookings.identityUnconfirmedAt),
    isNull(peopleWithRemoved.deletedAt),
    isNull(peopleWithRemoved.anonymizedAt),
  );
}

export type RecapPhotoEligibility =
  | { ok: true }
  | { ok: false; reason: "not_found" | "cancelled" | "limit" };

/** Off, every upload door refuses; photos already added stay, and staff can still take one down. */
async function diverPhotosOn(db: DbExecutor, shopId: string): Promise<boolean> {
  const [shop] = await db
    .select({ on: shops.diverPhotosEnabled })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  return shop?.on === true;
}

/**
 * `addRecapPhoto`'s gate, read-only, run before bytes reach blob storage. A
 * no-show reads as `"cancelled"`: a token link never discloses why it is closed.
 */
export async function canAddRecapPhoto(
  db: AppDb,
  bookingId: string,
): Promise<RecapPhotoEligibility> {
  const [booking] = await db
    .select({ shopId: bookings.shopId, status: bookings.status })
    .from(bookings)
    .where(eq(bookings.id, bookingId))
    .limit(1);
  if (!booking) return { ok: false, reason: "not_found" };
  if (!(await diverPhotosOn(db, booking.shopId))) return { ok: false, reason: "not_found" };
  if (booking.status === "cancelled" || booking.status === "no_show") {
    return { ok: false, reason: "cancelled" };
  }
  const [{ count: existing } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(recapPhotos)
    .where(and(eq(recapPhotos.shopId, booking.shopId), eq(recapPhotos.bookingId, bookingId)));
  if (existing >= MAX_RECAP_PHOTOS_PER_BOOKING) return { ok: false, reason: "limit" };
  return { ok: true };
}

export type AddRecapPhotoResult =
  | { ok: true; photo: RecapPhotoView }
  | { ok: false; reason: "not_found" | "cancelled" | "limit" };

/**
 * The booking row is locked `FOR UPDATE` so two concurrent uploads cannot both
 * pass the cap; PGlite is single-connection, so tests cannot show the race.
 */
export async function addRecapPhoto(
  db: AppDb,
  input: {
    bookingId: string;
    imageUrl: string;
    caption?: string | null;
    /** The sharer's own tick under "Add to my recap" (H-20261014-share-photo-with-boat); off unless given. */
    shareWithBoat?: boolean;
    now?: Date;
  },
): Promise<AddRecapPhotoResult> {
  return db.transaction(async (tx) => {
    const [booking] = await lockSeatRows(
      tx
        .select({ shopId: bookings.shopId, tripId: bookings.tripId, status: bookings.status })
        .from(bookings)
        .where(eq(bookings.id, input.bookingId)),
    );
    if (!booking) return { ok: false, reason: "not_found" };
    if (!(await diverPhotosOn(tx, booking.shopId))) return { ok: false, reason: "not_found" };
    if (booking.status === "cancelled" || booking.status === "no_show") {
      return { ok: false, reason: "cancelled" };
    }

    const [{ count: existing } = { count: 0 }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(recapPhotos)
      .where(
        and(eq(recapPhotos.shopId, booking.shopId), eq(recapPhotos.bookingId, input.bookingId)),
      );
    if (existing >= MAX_RECAP_PHOTOS_PER_BOOKING) return { ok: false, reason: "limit" };

    const caption = input.caption?.trim().slice(0, MAX_RECAP_CAPTION_LENGTH) || null;
    const [photo] = await tx
      .insert(recapPhotos)
      .values({
        shopId: booking.shopId,
        bookingId: input.bookingId,
        tripId: booking.tripId,
        imageUrl: input.imageUrl,
        caption,
        sharedWithBoatAt: input.shareWithBoat ? (input.now ?? nowDate()) : null,
      })
      .returning({
        id: recapPhotos.id,
        imageUrl: recapPhotos.imageUrl,
        caption: recapPhotos.caption,
      });
    if (!photo) return { ok: false, reason: "not_found" };
    return { ok: true, photo };
  });
}

export type StaffRecapPhoto = RecapPhotoView & {
  diverName: string;
  bookingId: string;
  /** The diver shared it with everyone on the boat, so it shows on their recaps too. */
  sharedWithBoat: boolean;
};

export async function listRecapPhotosForTrips(
  db: AppDb,
  shopId: string,
  tripIds: readonly string[],
): Promise<(StaffRecapPhoto & { tripId: string })[]> {
  if (tripIds.length === 0) return [];
  return db
    .select({
      id: recapPhotos.id,
      imageUrl: recapPhotos.imageUrl,
      caption: recapPhotos.caption,
      diverName: peopleWithRemoved.fullName,
      bookingId: recapPhotos.bookingId,
      tripId: recapPhotos.tripId,
      sharedWithBoat: sql<boolean>`${recapPhotos.sharedWithBoatAt} is not null`,
    })
    .from(recapPhotos)
    .innerJoin(bookings, eq(bookings.id, recapPhotos.bookingId))
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(and(eq(recapPhotos.shopId, shopId), inArray(recapPhotos.tripId, [...tripIds])))
    .orderBy(desc(recapPhotos.createdAt), asc(recapPhotos.imageUrl), asc(recapPhotos.id));
}

export type DeleteRecapPhotoResult =
  | { deleted: true; imageUrl: string; personId: string }
  | { deleted: false };

/** Returns the removed row's URL: the caller queues the blob's deletion. */
export async function deleteRecapPhoto(
  db: AppDb,
  shopId: string,
  photoId: string,
): Promise<DeleteRecapPhotoResult> {
  const [removed] = await db
    .delete(recapPhotos)
    .where(and(eq(recapPhotos.id, photoId), eq(recapPhotos.shopId, shopId)))
    .returning({ imageUrl: recapPhotos.imageUrl, bookingId: recapPhotos.bookingId });
  if (!removed) return { deleted: false };
  const [booking] = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(and(eq(bookings.id, removed.bookingId), eq(bookings.shopId, shopId)));
  if (!booking) throw new Error("recap_photo_subject_missing");
  return { deleted: true, imageUrl: removed.imageUrl, personId: booking.personId };
}

/**
 * Pass the booking the verified token resolved to, never one the form names: a
 * photo of another seat then matches no row.
 */
export async function unshareRecapPhoto(
  db: AppDb,
  input: { bookingId: string; photoId: string },
): Promise<{ ok: boolean }> {
  const [cleared] = await db
    .update(recapPhotos)
    .set({ sharedWithBoatAt: null })
    .where(
      and(
        eq(recapPhotos.id, input.photoId),
        eq(recapPhotos.bookingId, input.bookingId),
        isNotNull(recapPhotos.sharedWithBoatAt),
      ),
    )
    .returning({ id: recapPhotos.id });
  return { ok: Boolean(cleared) };
}

/** Staff photos taken on a departure, newest first. They are shared into each diver recap. */
export type CrewRecapPhoto = { id: string; imageUrl: string };

export type CrewRecapPhotoEligibility =
  | { ok: true }
  | { ok: false; reason: "not_found" | "not_ended" | "not_staff" | "limit" };

async function canStaffUploadCrewRecapPhoto(db: AppDb, shopId: string, personId: string) {
  const roles = await loadActiveStaffRoles(db, shopId, personId);
  return Boolean(roles && isStaff(roles));
}

/** Pre-storage gate; `addCrewRecapPhoto` repeats it under a trip lock. */
export async function canAddCrewRecapPhoto(
  db: AppDb,
  input: { shopId: string; tripId: string; uploadedByPersonId: string; now?: Date },
): Promise<CrewRecapPhotoEligibility> {
  const now = input.now ?? nowDate();
  if (!(await canStaffUploadCrewRecapPhoto(db, input.shopId, input.uploadedByPersonId))) {
    return { ok: false, reason: "not_staff" };
  }
  if (!(await diverPhotosOn(db, input.shopId))) return { ok: false, reason: "not_found" };
  const [trip] = await db
    .select({ endsAt: trips.endsAt, status: trips.status })
    .from(trips)
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId)))
    .limit(1);
  if (trip?.status !== "scheduled") return { ok: false, reason: "not_found" };
  if (trip.endsAt > now) return { ok: false, reason: "not_ended" };
  const [{ count: existing } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(tripRecapPhotos)
    .where(and(eq(tripRecapPhotos.shopId, input.shopId), eq(tripRecapPhotos.tripId, input.tripId)));
  return existing >= MAX_CREW_RECAP_PHOTOS_PER_TRIP ? { ok: false, reason: "limit" } : { ok: true };
}

export type AddCrewRecapPhotoResult =
  | { ok: true; photo: CrewRecapPhoto }
  | { ok: false; reason: "not_found" | "not_ended" | "not_staff" | "limit" };

/** No booking on the row: one upload is shared into every diver recap of the departure. */
export async function addCrewRecapPhoto(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    uploadedByPersonId: string;
    imageUrl: string;
    now?: Date;
  },
): Promise<AddCrewRecapPhotoResult> {
  const now = input.now ?? nowDate();
  return db.transaction(async (tx) => {
    const roles = await loadActiveStaffRoles(tx, input.shopId, input.uploadedByPersonId);
    if (!roles || !isStaff(roles)) return { ok: false, reason: "not_staff" } as const;
    if (!(await diverPhotosOn(tx, input.shopId)))
      return { ok: false, reason: "not_found" } as const;
    const [trip] = await tx
      .select({ endsAt: tripsWithDeleted.endsAt, status: tripsWithDeleted.status })
      .from(tripsWithDeleted)
      .where(
        and(
          eq(tripsWithDeleted.id, input.tripId),
          eq(tripsWithDeleted.shopId, input.shopId),
          isNull(tripsWithDeleted.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (trip?.status !== "scheduled") return { ok: false, reason: "not_found" } as const;
    if (trip.endsAt > now) return { ok: false, reason: "not_ended" } as const;
    if (await hasSentTripRecap(tx, input.shopId, input.tripId)) {
      return { ok: false, reason: "not_found" } as const;
    }
    const [{ count: existing } = { count: 0 }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(tripRecapPhotos)
      .where(
        and(eq(tripRecapPhotos.shopId, input.shopId), eq(tripRecapPhotos.tripId, input.tripId)),
      );
    if (existing >= MAX_CREW_RECAP_PHOTOS_PER_TRIP) return { ok: false, reason: "limit" } as const;
    const [photo] = await tx
      .insert(tripRecapPhotos)
      .values({
        shopId: input.shopId,
        tripId: input.tripId,
        imageUrl: input.imageUrl,
        uploadedByPersonId: input.uploadedByPersonId,
      })
      .returning({ id: tripRecapPhotos.id, imageUrl: tripRecapPhotos.imageUrl });
    if (!photo) throw new Error("addCrewRecapPhoto: insert returned no row");
    return { ok: true, photo } as const;
  });
}

export async function listCrewRecapPhotosForTrips(
  db: AppDb,
  shopId: string,
  tripIds: readonly string[],
): Promise<(CrewRecapPhoto & { tripId: string })[]> {
  if (tripIds.length === 0) return [];
  return db
    .select({
      id: tripRecapPhotos.id,
      imageUrl: tripRecapPhotos.imageUrl,
      tripId: tripRecapPhotos.tripId,
    })
    .from(tripRecapPhotos)
    .where(and(eq(tripRecapPhotos.shopId, shopId), inArray(tripRecapPhotos.tripId, [...tripIds])))
    .orderBy(
      desc(tripRecapPhotos.createdAt),
      asc(tripRecapPhotos.imageUrl),
      asc(tripRecapPhotos.id),
    );
}

export type DeleteCrewRecapPhotoResult = { deleted: true; imageUrl: string } | { deleted: false };

/** Delete a shared close-out image and return its URL for tracked Blob cleanup. */
export async function deleteCrewRecapPhoto(
  db: AppDb,
  shopId: string,
  photoId: string,
): Promise<DeleteCrewRecapPhotoResult> {
  const [removed] = await db
    .delete(tripRecapPhotos)
    .where(and(eq(tripRecapPhotos.id, photoId), eq(tripRecapPhotos.shopId, shopId)))
    .returning({ imageUrl: tripRecapPhotos.imageUrl });
  return removed ? { deleted: true, imageUrl: removed.imageUrl } : { deleted: false };
}

/** A rejected upload has no record to recover; keep its permanent cleanup attributable and retryable. */
export async function retireRejectedRecapPhoto(
  db: AppDb,
  bookingId: string,
  url: string,
): Promise<void> {
  const [booking] = await db
    .select({ shopId: bookings.shopId, personId: bookings.personId })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  if (!booking) throw new Error("recap_photo_subject_missing");
  await queueAndAttemptMediaDeletion(db, {
    shopId: booking.shopId,
    personId: booking.personId,
    kind: "recap_photo",
    url,
    purgeVersions: true,
  });
}
