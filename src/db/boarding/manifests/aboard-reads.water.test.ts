import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, tripAssignments, trips } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { firstRow } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { rollCallScenes } from "@/test/roll-call-scenes";
import { listCountedAboardBlockedByTrip, onTheWaterByRollCall } from "./aboard-reads";

const ctx = fileScopedShopContext();
const { boat, sceneOf } = rollCallScenes(ctx);

const answer = () => onTheWaterByRollCall(ctx.db, boat);

/** A count synced from a copy saved before the departure was moved: evidence nobody can place. */
async function countFromAnOldCopy(kind: "diver" | "crew") {
  const { db } = ctx;
  const trip = firstRow(await db.select().from(trips).where(eq(trips.id, boat.tripId)), "trip");
  const seat = firstRow(
    await db.select().from(bookings).where(eq(bookings.id, boat.bookingId)),
    "seat",
  );
  const place = firstRow(
    await db.select().from(tripAssignments).where(eq(tripAssignments.tripId, boat.tripId)),
    "place",
  );
  await seedRollCallEvidence(db, {
    shopId: boat.shopId,
    tripId: boat.tripId,
    recordedByPersonId: boat.ownerId,
    checkpoint: "departure",
    status: "boarded",
    source: "offline",
    occurredAt: nowDate(),
    offlineMeetingGeneration: trip.offlineMeetingGeneration + 7,
    ...(kind === "diver"
      ? { bookingId: seat.id, offlineAssignmentGeneration: seat.offlineAssignmentGeneration }
      : {
          subjectKind: "crew" as const,
          crewPersonId: boat.crewId,
          offlineCrewAssignmentId: place.offlineIncarnation,
        }),
  });
}

describe("whether the roll call puts a seat's diver on the water", () => {
  const seatTheCaptain = () =>
    ctx.db.update(bookings).set({ personId: boat.crewId }).where(eq(bookings.id, boat.bookingId));

  it("says nothing for a seat nobody has counted", async () => {
    expect(await answer()).toBeNull();
  });

  it("is uncertain while a count from an old copy still wants a recount", async () => {
    await countFromAnOldCopy("diver");
    expect(await answer()).toBe("uncertain");
  });

  it("is uncertain while the crew's count of that person still wants one", async () => {
    await countFromAnOldCopy("crew");
    expect(await answer()).toBeNull();
    await seatTheCaptain();
    expect(await answer()).toBe("uncertain");
  });

  it("goes by the crew's count for a crew member holding a seat", async () => {
    await seatTheCaptain();
    expect(await sceneOf(ctx.db, "crew").send()).toMatchObject({ ok: true });
    expect(await answer()).toBe("boarded");
  });
});

it("names nobody counted aboard while blocked when asked about no departure", async () => {
  expect(await listCountedAboardBlockedByTrip(ctx.db, ctx.shop.id, [])).toEqual(new Map());
});
