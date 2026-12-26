import { expect, it } from "vitest";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { desk, runStoppedAtItsFirstCrew } from "@/test/departure-desk";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { addRun } from "./add-departure";

describePostgres("a daily run going up beside a roll-call tap", () => {
  it("does not hold the tap up behind a merge that waits for the run", async () => {
    const pg = await postgresTestDb();
    const at = await desk(pg.db);
    const { adding, gate, datesCrewed } = await runStoppedAtItsFirstCrew(pg, addRun, at);
    const evidence = (mode: "rewrite" | "boarding") => {
      const locked = pg
        .connect()
        .transaction((tx) => lockBoardingCertificationEvidence(tx, at.author.shopId, mode));
      locked.catch(() => undefined);
      return locked;
    };
    let merging: Promise<unknown> | undefined;
    let tapping: Promise<number> | undefined;
    try {
      merging = evidence("rewrite");
      await waitForLockWaiters(pg.db, 2);
      tapping = evidence("boarding").then(datesCrewed);
      tapping.catch(() => undefined);
      await waitForLockWaiters(pg.db, 3);
    } finally {
      await gate.release();
    }
    await merging;
    const dates = await tapping;
    expect(await adding).toMatchObject({ ok: true });
    expect(dates).toBeGreaterThan(0);
    expect(dates).toBeLessThan(5);
  });
});
