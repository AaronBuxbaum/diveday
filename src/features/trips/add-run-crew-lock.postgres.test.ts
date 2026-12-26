import { expect, it } from "vitest";
import { changeTripCrewOutcome, createTrip } from "@/db/trips/trips";
import { mustExist } from "@/lib/platform/must-exist";
import { nowMs } from "@/lib/time/clock";
import { desk, HOUR_MS, runStoppedAtItsFirstCrew } from "@/test/departure-desk";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { addRun } from "./add-departure";

describePostgres("a daily run going up beside another boat's crew change", () => {
  it("crews one date at a time, so the change goes in between", async () => {
    const pg = await postgresTestDb();
    const at = await desk(pg.db);
    const today = await createTrip(pg.db, {
      ...at.shape,
      startsAt: new Date(nowMs() + HOUR_MS),
      endsAt: new Date(nowMs() + 2 * HOUR_MS),
      title: "Today",
    });
    const { adding, gate, datesCrewed } = await runStoppedAtItsFirstCrew(pg, addRun, at);
    let changing: Promise<{ ok: boolean; dates: number }> | undefined;
    try {
      changing = changeTripCrewOutcome(
        pg.connect(),
        at.author.shopId,
        mustExist(today, "today's boat").id,
        { operation: "assign", personId: mustExist(at.crew[0], "the divemaster") },
        { actorPersonId: at.author.actorPersonId },
      ).then(async ({ ok }) => ({ ok, dates: await datesCrewed() }));
      changing.catch(() => undefined);
      await waitForLockWaiters(pg.db, 2);
    } finally {
      await gate.release();
    }
    const change = await changing;
    expect(await adding).toMatchObject({ ok: true });
    expect(change.ok).toBe(true);
    expect(change.dates).toBeGreaterThan(0);
    expect(change.dates).toBeLessThan(5);
  });
});
