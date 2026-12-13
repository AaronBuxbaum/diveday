import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getTripManifest } from "@/db/boarding/manifests";
import { listTripReadiness } from "@/db/boarding/readiness";
import {
  boats,
  buddyTeamMembers,
  peopleWithRemoved,
  rollCallEventsBothSubjects,
  tripAssignments,
  tripDives,
  tripLenses,
  tripStageEvents,
  tripsWithDeleted,
} from "@/db/schema";
import { crewClashes } from "@/db/trips/trips-crew-clashes";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { AT_SEA_ABOARD, AT_SEA_DAY_TITLE, AT_SEA_STILL_DOWN } from "./boat-at-sea";
import { OWNER_NAME } from "./cast";

/**
 * **The demo has a boat at sea, halfway through her roll call**: at the
 * frozen 9:30 AM clock she sailed at 6:30, dive 1
 * is counted, and dive 2's count reads nine of eleven back aboard with one
 * buddy pair still down. Every word of the record is behind the clock.
 */
describe("the boat at sea", () => {
  const context = fileScopedShopContext({ history: true });

  async function boatAtSea() {
    const { db, shop } = context;
    const [trip] = await db
      .select()
      .from(tripsWithDeleted)
      .where(
        and(eq(tripsWithDeleted.shopId, shop.id), eq(tripsWithDeleted.title, AT_SEA_DAY_TITLE)),
      );
    if (!trip) throw new Error("expected the boat at sea");
    return { db, shop, trip };
  }

  it("is underway, on a hull, with her owner skippering", async () => {
    const { db, trip } = await boatAtSea();
    const [stage] = await db
      .select({ stage: tripStageEvents.stage, by: tripStageEvents.recordedByPersonId })
      .from(tripStageEvents)
      .where(eq(tripStageEvents.tripId, trip.id))
      .orderBy(desc(tripStageEvents.recordedAt))
      .limit(1);
    expect(stage?.stage).toBe("underway");
    expect(trip.startsAt.getTime()).toBeLessThan(nowDate().getTime());
    expect(trip.endsAt.getTime()).toBeGreaterThan(nowDate().getTime());
    const [hull] = await db
      .select({ name: boats.name })
      .from(boats)
      .where(eq(boats.id, trip.boatId ?? ""));
    expect(hull?.name).toBe("Mantis I");
    const [skipper] = await db
      .select({ fullName: peopleWithRemoved.fullName, id: peopleWithRemoved.id })
      .from(tripAssignments)
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, tripAssignments.personId))
      .where(and(eq(tripAssignments.tripId, trip.id), eq(tripAssignments.tripRole, "captain")));
    expect(skipper?.fullName).toBe(OWNER_NAME);
    expect(stage?.by).toBe(skipper?.id);
    const [lens] = await db
      .select({ name: tripLenses.name })
      .from(tripLenses)
      .where(eq(tripLenses.id, trip.lensId ?? ""));
    expect(lens?.name).toBe("Easygoing reef");
  });

  it("carries only divers the boarding gate clears", async () => {
    const { db, shop, trip } = await boatAtSea();
    const readiness = await listTripReadiness(db, shop.id, trip.id);
    expect(readiness).toHaveLength(AT_SEA_ABOARD);
    expect(readiness.every((row) => row.readiness.status === "ready")).toBe(true);
  });

  it("has dive 1 counted and dive 2 open: nine of eleven back aboard, one buddy pair down", async () => {
    const { db, shop, trip } = await boatAtSea();
    const afterDiveOne = await getTripManifest(db, shop.id, trip.id, "after_dive_1");
    expect(afterDiveOne?.summary.boarded).toBe(AT_SEA_ABOARD);
    expect(afterDiveOne?.summary.awaiting).toBe(0);
    const afterDiveTwo = await getTripManifest(db, shop.id, trip.id, "after_dive_2");
    expect(afterDiveTwo?.summary.totalDivers).toBe(AT_SEA_ABOARD);
    expect(afterDiveTwo?.summary.boarded).toBe(AT_SEA_ABOARD - AT_SEA_STILL_DOWN);
    expect(afterDiveTwo?.summary.awaiting).toBe(AT_SEA_STILL_DOWN);
    // Nobody is reported missing: two names are still to call, that is all.
    expect(afterDiveTwo?.summary.notBackAboard).toBe(0);

    const counted = await db
      .select({ bookingId: rollCallEventsBothSubjects.bookingId })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.tripId, trip.id),
          eq(rollCallEventsBothSubjects.subjectKind, "seat"),
          eq(rollCallEventsBothSubjects.checkpoint, "after_dive_2"),
        ),
      );
    const roster = readinessIds(await listTripReadiness(db, shop.id, trip.id));
    const down = roster.filter((id) => !counted.some((row) => row.bookingId === id));
    expect(down).toHaveLength(AT_SEA_STILL_DOWN);
    const teams = await db
      .select({ pairId: buddyTeamMembers.pairId })
      .from(buddyTeamMembers)
      .where(inArray(buddyTeamMembers.bookingId, down));
    expect(new Set(teams.map((row) => row.pairId)).size).toBe(1);
  });

  it("keeps a guide down with the last pair, her own count still open", async () => {
    const { db, trip } = await boatAtSea();
    const counted = await db
      .select({ personId: rollCallEventsBothSubjects.crewPersonId })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.tripId, trip.id),
          eq(rollCallEventsBothSubjects.subjectKind, "crew"),
          eq(rollCallEventsBothSubjects.checkpoint, "after_dive_2"),
        ),
      );
    const guides = await db
      .select({ personId: tripAssignments.personId })
      .from(tripAssignments)
      .where(and(eq(tripAssignments.tripId, trip.id), eq(tripAssignments.tripRole, "divemaster")));
    const stillDown = guides.filter(
      (guide) => !counted.some((row) => row.personId === guide.personId),
    );
    expect(stillDown).toHaveLength(1);
  });

  /**
   * **Deepest dive first, and a guide never reads as leading nine** (dive-domain review of the demo
   * reseed): Molasses at 12 m before Pickles at
   * 8 m, and the first guide surfaces with the last of her six divers, the
   * shop's six to one, not after the trio that is the second guide's group.
   */
  it("dives the deeper reef first", async () => {
    const { db, trip } = await boatAtSea();
    const plan = await db
      .select({ title: tripDives.title })
      .from(tripDives)
      .where(eq(tripDives.tripId, trip.id))
      .orderBy(asc(tripDives.diveNumber));
    expect(plan.map((dive) => dive.title)).toEqual(["Molasses Reef", "Pickles Reef"]);
  });

  it("brings the first guide up with her six, before the second guide's trio", async () => {
    const { db, trip } = await boatAtSea();
    const guides = await db
      .select({ personId: tripAssignments.personId })
      .from(tripAssignments)
      .where(and(eq(tripAssignments.tripId, trip.id), eq(tripAssignments.tripRole, "divemaster")));
    const [guideBack] = await db
      .select({ at: rollCallEventsBothSubjects.occurredAt })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.tripId, trip.id),
          eq(rollCallEventsBothSubjects.checkpoint, "after_dive_2"),
          inArray(
            rollCallEventsBothSubjects.crewPersonId,
            guides.map((guide) => guide.personId),
          ),
        ),
      );
    if (!guideBack) throw new Error("expected the first guide counted back");
    const divers = await db
      .select({ at: rollCallEventsBothSubjects.occurredAt })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.tripId, trip.id),
          eq(rollCallEventsBothSubjects.subjectKind, "seat"),
          eq(rollCallEventsBothSubjects.checkpoint, "after_dive_2"),
        ),
      );
    const upWithOrBefore = divers.filter((row) => row.at.getTime() <= guideBack.at.getTime());
    expect(upWithOrBefore).toHaveLength(6);
  });

  it("writes no word ahead of the clock", async () => {
    const { db, trip } = await boatAtSea();
    const now = nowDate().getTime();
    const divers = await db
      .select({ at: rollCallEventsBothSubjects.occurredAt })
      .from(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.tripId, trip.id));
    const crew = await db
      .select({ at: rollCallEventsBothSubjects.occurredAt })
      .from(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.tripId, trip.id));
    for (const row of [...divers, ...crew]) expect(row.at.getTime()).toBeLessThanOrEqual(now);
  });

  it("puts nobody on two hulls at once", async () => {
    const { db, shop, trip } = await boatAtSea();
    expect(await crewClashes(db, shop.id, trip.id, nowDate())).toEqual([]);
  });
  /**
   * The close-out plumbing for a count still being taken (dive-domain review
   * of 56ba7c1): the station reads still out at dive 2's open count, so its
   * Open roll call link goes to after_dive_2, and the same boat read as a past
   * day's record never softens.
   */
});

function readinessIds(rows: { booking: { id: string } }[]): string[] {
  return rows.map((row) => row.booking.id);
}
