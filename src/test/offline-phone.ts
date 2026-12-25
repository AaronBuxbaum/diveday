import { eq } from "drizzle-orm";
import { getTripManifests, recordRollCall } from "@/db/boarding/manifests";
import type { AppDb } from "@/db/client";
import { seatMarks, tripRequirements } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { buildOfflineManifestCopies } from "@/features/boarding/offline-manifest-snapshots";
import { rollCallRowState } from "@/lib/boarding/manifests";
import { clientRollCallEvidenceId } from "@/lib/boarding/roll-call-causality";
import { HOUR_MS, nowDate, nowMs } from "@/lib/time/clock";
import { insertBooking, insertPerson, insertTrip } from "./rows";

const MINUTE = 60_000;
const COUNT = "after_dive_1";

export type Word = "back" | "not back";
const STATUS = { back: "boarded", "not back": "not_boarded" } as const;

type Shop = Parameters<typeof buildOfflineManifestCopies>[1];
export type BoatAtSea = {
  shop: Shop;
  ownerId: string;
  tripId: string;
  otherTripId: string;
  bookingId: string;
};

export async function boatAtSea(
  db: AppDb,
  shop: Shop,
  ownerId: string,
  { countedAtTheDock = true } = {},
): Promise<BoatAtSea> {
  const startsAt = new Date(nowMs() - 10 * MINUTE);
  const boat = async (title: string) => {
    const trip = await insertTrip(db, shop.id, {
      title,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
      capacity: 4,
    });
    await db.insert(tripRequirements).values({
      shopId: shop.id,
      tripId: trip.id,
      requiresWaiver: false,
      requiresPayment: false,
    });
    return trip.id;
  };
  const tripId = await boat("Counted boat");
  const otherTripId = await boat("Other boat");
  const diver = await insertPerson(db, shop.id, { fullName: "Counted Diver" });
  const seat = await insertBooking(db, { shopId: shop.id, tripId, personId: diver.id });
  const dockCount = [
    {
      bookingId: seat.id,
      shopId: shop.id,
      tripId,
      recordedByPersonId: ownerId,
      status: "boarded" as const,
      checkpoint: "departure" as const,
      source: "live" as const,
      occurredAt: new Date(nowMs() - 8 * MINUTE),
    },
  ];
  if (countedAtTheDock) await seedRollCallEvidence(db, dockCount);
  return { shop, ownerId, tripId, otherTripId, bookingId: seat.id };
}

export async function diverOnTheCount(db: AppDb, boat: BoatAtSea) {
  const manifests = await getTripManifests(db, boat.shop.id, boat.tripId);
  const count = manifests?.find((entry) => entry.checkpoint === COUNT);
  const diver = count?.divers.find((entry) => entry.bookingId === boat.bookingId);
  if (!diver) return null;
  return {
    observed: diver.rollCallContext?.observedEvidenceIds ?? [],
    conflict: diver.rollCallContext?.conflict ?? false,
    readsBack: rollCallRowState(COUNT, diver.rollCall).boarded,
  };
}

export async function saveCopy(db: AppDb, boat: BoatAtSea) {
  const { payloads } = await buildOfflineManifestCopies(db, boat.shop, boat.ownerId, [boat.tripId]);
  const [saved] = payloads;
  const witness = saved?.rollCallWitnesses?.[`seat:${boat.bookingId}:${COUNT}`];
  if (!saved?.snapshotId || !witness) throw new Error("the phone could not save the boat");
  return {
    meetingDay: saved.rollCallMeetingDay ?? 0,
    offlineSnapshotId: saved.snapshotId,
    offlineErasureEpochToken: saved.erasureEpochToken,
    offlineSnapshotSavedAt: nowDate(),
    rollCallWitness: witness,
  };
}
export type SavedCopy = Awaited<ReturnType<typeof saveCopy>>;

export function sendTap(
  db: AppDb,
  boat: BoatAtSea,
  copy: SavedCopy,
  tap: { id: string; word: Word; observed: string[] },
) {
  return recordRollCall(db, {
    ...copy,
    ...seatOf(boat),
    source: "offline",
    checkpoint: COUNT,
    clientEventId: tap.id,
    status: STATUS[tap.word],
    observedEvidenceIds: tap.observed,
    occurredAt: new Date(nowMs() - MINUTE),
  });
}

export function tapLive(db: AppDb, boat: BoatAtSea, word: Word, observed: string[]) {
  return recordRollCall(db, {
    ...seatOf(boat),
    checkpoint: COUNT,
    status: STATUS[word],
    observedEvidenceIds: observed,
  });
}

const seatOf = (boat: BoatAtSea) => ({
  shopId: boat.shop.id,
  tripId: boat.tripId,
  bookingId: boat.bookingId,
  recordedByPersonId: boat.ownerId,
});

export async function storedCounts(db: AppDb, boat: BoatAtSea) {
  const rows = await db
    .select()
    .from(seatMarks)
    .where(eq(seatMarks.bookingId, boat.bookingId))
    .orderBy(seatMarks.seq);
  return rows
    .filter((row) => row.checkpoint === COUNT)
    .map((row) => ({
      id: row.clientEventId ? clientRollCallEvidenceId(row.clientEventId) : `server:${row.id}`,
      source: row.source,
      word: row.statementStatus === "boarded" ? ("back" as const) : ("not back" as const),
      observed: row.observedEvidenceIds ?? [],
    }));
}
