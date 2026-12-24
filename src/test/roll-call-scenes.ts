import { eq } from "drizzle-orm";
import { beforeEach } from "vitest";
import { recordCrewRollCall, recordRollCall } from "@/db/boarding/manifests";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { bookings, tripAssignments, tripRequirements, tripsWithDeleted } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { buildOfflineManifestCopies } from "@/features/boarding/offline-manifest-snapshots";
import { nowDate, nowMs } from "@/lib/time/clock";
import type { fileScopedShopContext } from "./db";
import { SEEDED_CAPTAIN_EMAIL, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "./staff-session";

export const MINUTE = 60_000;
export const NOBODY = "00000000-0000-4000-8000-000000000001";
export const TAP = "00000000-0000-4000-8000-0000000000a1";

type Shared = Omit<Parameters<typeof recordCrewRollCall>[1], "personId">;
export type Kind = "diver" | "crew";
type Send = (
  over?: Partial<Shared>,
  as?: { kind?: Kind; id?: string },
) => ReturnType<typeof recordCrewRollCall | typeof recordRollCall>;
type Boat = { shopId: string; tripId: string; ownerId: string; crewId: string; bookingId: string };
export type Scene = { inside: AppDb; boat: Boat; send: Send; kind: Kind };

/** One departure under way, with a diver seated and a captain rostered, for each test. */
export function rollCallScenes(ctx: ReturnType<typeof fileScopedShopContext>) {
  const boat: Boat = { shopId: "", tripId: "", ownerId: "", crewId: "", bookingId: "" };
  beforeEach(async () => {
    const { db, shop } = ctx;
    const startsAt = new Date(nowMs() + 48 * 60 * MINUTE);
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Write-by-write departure",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * 60 * MINUTE),
      capacity: 4,
    });
    if (!trip) throw new Error("departure not created");
    await db
      .update(tripRequirements)
      .set({ minimumCertificationLevel: null, requiresWaiver: false, requiresPayment: false })
      .where(eq(tripRequirements.tripId, trip.id));
    const seated = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "Write Diver",
      email: "write.diver@example.com",
    });
    if (!seated.ok) throw new Error("diver not seated");
    const crewId = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
    await db.insert(tripAssignments).values({ shopId: shop.id, tripId: trip.id, personId: crewId });
    const departed = new Date(nowMs() - 10 * MINUTE);
    await db
      .update(tripsWithDeleted)
      .set({ startsAt: departed, endsAt: new Date(departed.getTime() + 4 * 60 * MINUTE) })
      .where(eq(tripsWithDeleted.id, trip.id));
    Object.assign(boat, {
      shopId: shop.id,
      tripId: trip.id,
      ownerId: await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL),
      crewId,
      bookingId: seated.bookingId,
    } satisfies Boat);
  });

  const sceneOf = (inside: AppDb, kind: Kind): Scene => ({
    inside,
    boat,
    kind,
    send: (over = {}, as = {}) => {
      const input: Shared = {
        shopId: boat.shopId,
        tripId: boat.tripId,
        recordedByPersonId: boat.ownerId,
        status: "boarded",
        ...over,
      };
      return (as.kind ?? kind) === "diver"
        ? recordRollCall(inside, { ...input, bookingId: as.id ?? boat.bookingId })
        : recordCrewRollCall(inside, { ...input, personId: as.id ?? boat.crewId });
    },
  });

  const offline = {
    source: "offline",
    clientEventId: TAP,
    offlineSnapshotSavedAt: nowDate(),
    occurredAt: new Date(nowMs() - 5 * MINUTE),
  } as const;

  const setTrip = (inside: AppDb, values: Partial<typeof tripsWithDeleted.$inferInsert>) =>
    inside.update(tripsWithDeleted).set(values).where(eq(tripsWithDeleted.id, boat.tripId));
  const cancelled = (minutesAgo: number) => ({
    status: "cancelled" as const,
    cancelledAt: new Date(nowMs() - minutesAgo * MINUTE),
  });
  const idOf = (outcome: Awaited<ReturnType<Send>>) => {
    if (!outcome.ok) throw new Error(`fixture mark refused: ${outcome.reason}`);
    return outcome.eventId;
  };
  const block = (inside: AppDb) =>
    inside
      .update(tripRequirements)
      .set({ requiresWaiver: true })
      .where(eq(tripRequirements.tripId, boat.tripId));

  /** The desk released a seat this scene's subject holds. */
  const releaseSeat = ({ inside, kind }: Scene) =>
    inside
      .update(bookings)
      .set({ status: "no_show", ...(kind === "crew" ? { personId: boat.crewId } : {}) })
      .where(eq(bookings.id, boat.bookingId));

  /** A tap made on a real saved copy of this departure. */
  async function witnessed({ inside, kind }: Scene) {
    const [saved] = (
      await buildOfflineManifestCopies(inside, ctx.shop, boat.ownerId, [boat.tripId])
    ).payloads;
    if (!saved?.snapshotId) throw new Error("no saved copy");
    const key = kind === "diver" ? `seat:${boat.bookingId}` : `crew:${boat.crewId}`;
    const rollCallWitness = saved.rollCallWitnesses?.[`${key}:departure`];
    if (!rollCallWitness) throw new Error("no witness");
    return {
      ...offline,
      meetingDay: saved.rollCallMeetingDay ?? 0,
      offlineSnapshotId: saved.snapshotId,
      offlineErasureEpochToken: saved.erasureEpochToken,
      observedEvidenceIds: [],
      rollCallWitness,
    };
  }

  return {
    boat,
    sceneOf,
    offline,
    idOf,
    setTrip,
    cancelled,
    block,
    releaseSeat,
    witnessed,
  };
}
