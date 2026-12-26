import { expect, it } from "vitest";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { mergeDiverRecords } from "@/db/people/diver-merge";
import { createTrip } from "@/db/trips/trips";
import { mustExist } from "@/lib/platform/must-exist";
import { nowMs } from "@/lib/time/clock";
import { desk } from "@/test/departure-desk";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { insertInterest, insertPerson } from "@/test/rows";
import { addDeparture } from "./add-departure";

describePostgres("adding a second boat for a wait list", () => {
  it("finishes, and so does a merge of a diver waiting for the new boat", async () => {
    const pg = await postgresTestDb();
    const { author, crew, shape } = await desk(pg.db);
    const { shopId, actorPersonId } = author;
    const waiting = await insertPerson(pg.db, shopId, { fullName: "Wendy Waiting" });
    const twin = await insertPerson(pg.db, shopId, { fullName: "Wendy Waiting" });
    const full = mustExist(await createTrip(pg.db, { ...shape, title: "Full boat" }), "a boat");
    await insertInterest(pg.db, {
      shopId,
      tripId: full.id,
      scope: "departure",
      askedBy: "diver",
      personId: waiting.id,
      askedAt: new Date(nowMs()),
      partySize: 1,
    });
    let merging: Promise<unknown> | undefined;
    let adding: Promise<unknown> | undefined;
    await pg.connect().transaction(async (tx) => {
      await lockBoardingCertificationEvidence(tx, shopId, "boarding");
      merging = mergeDiverRecords({
        db: pg.connect(),
        shopId,
        personId: twin.id,
        survivorId: waiting.id,
        actorPersonId,
      });
      merging.catch(() => undefined);
      await waitForLockWaiters(pg.db, 1);
      adding = addDeparture(pg.connect(), author, {
        departure: { trip: { ...shape, title: "Second boat" }, crew },
        also: null,
        asked: { interestIds: [], carryFromTripId: full.id },
      });
      adding.catch(() => undefined);
      await waitForLockWaiters(pg.db, 2);
    });
    await merging;
    expect(await adding).toMatchObject({ ok: true, crewIncomplete: false });
  });
});
