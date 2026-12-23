import { and, eq, isNull, or } from "drizzle-orm";
import { expect, it } from "vitest";
import { tripsWithDeleted } from "@/db/schema";
import { createBoat } from "@/features/crew-and-boats/boats/store";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { raceShop } from "@/test/postgres-shop";
import { createTrip, moveTrip } from "./trips";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describePostgres("moveTrip transaction composition", () => {
  it("rolls back related writes when the expected companion schedule changes", async () => {
    const pg = await postgresTestDb();
    const shop = await raceShop(pg.db, "Move transaction");
    const hull = await createBoat(pg.db, {
      shopId: shop.id,
      name: "Move transaction hull",
      capacity: 8,
    });
    const hostStartsAt = new Date("2035-03-12T12:00:00.000Z");
    const hostEndsAt = new Date("2035-03-12T16:00:00.000Z");
    const moverStartsAt = new Date("2035-03-12T17:00:00.000Z");
    const moverEndsAt = new Date("2035-03-12T21:00:00.000Z");
    const host = await createTrip(pg.db, {
      shopId: shop.id,
      title: "Transaction host",
      startsAt: hostStartsAt,
      endsAt: hostEndsAt,
      capacity: 8,
    });
    const mover = await createTrip(pg.db, {
      shopId: shop.id,
      title: "Transaction mover",
      startsAt: moverStartsAt,
      endsAt: moverEndsAt,
      capacity: 8,
    });
    if (!host || !mover) throw new Error("transaction trips missing");

    const hostChanged = deferred();
    const releaseHostChange = deferred();
    const changedHostStartsAt = new Date("2035-03-13T12:00:00.000Z");
    const changedHostEndsAt = new Date("2035-03-13T16:00:00.000Z");
    const hostChange = pg.connect().transaction(async (tx) => {
      await tx
        .update(tripsWithDeleted)
        .set({
          startsAt: changedHostStartsAt,
          endsAt: changedHostEndsAt,
        })
        .where(and(eq(tripsWithDeleted.id, host.id), eq(tripsWithDeleted.shopId, shop.id)));
      hostChanged.resolve();
      await releaseHostChange.promise;
    });
    await hostChanged.promise;

    const move = moveTrip(pg.connect(), shop.id, mover.id, hostStartsAt, {
      beforeMove: async (tx) => {
        const assigned = await tx
          .update(tripsWithDeleted)
          .set({ boatId: hull.id })
          .where(
            and(
              eq(tripsWithDeleted.shopId, shop.id),
              eq(tripsWithDeleted.status, "scheduled"),
              isNull(tripsWithDeleted.deletedAt),
              or(
                and(
                  eq(tripsWithDeleted.id, host.id),
                  eq(tripsWithDeleted.startsAt, hostStartsAt),
                  eq(tripsWithDeleted.endsAt, hostEndsAt),
                ),
                eq(tripsWithDeleted.id, mover.id),
              ),
            ),
          )
          .returning({ id: tripsWithDeleted.id });
        if (assigned.length !== 2) throw new Error("host schedule changed before the move");
      },
    });

    try {
      await waitForLockWaiters(pg.db, 1);
    } finally {
      releaseHostChange.resolve();
    }
    await hostChange;
    await expect(move).rejects.toThrow("host schedule changed before the move");

    const persisted = await pg.db
      .select({
        id: tripsWithDeleted.id,
        boatId: tripsWithDeleted.boatId,
        startsAt: tripsWithDeleted.startsAt,
      })
      .from(tripsWithDeleted)
      .where(
        and(
          eq(tripsWithDeleted.shopId, shop.id),
          or(eq(tripsWithDeleted.id, host.id), eq(tripsWithDeleted.id, mover.id)),
        ),
      )
      .orderBy(tripsWithDeleted.id);
    expect(persisted.find((trip) => trip.id === host.id)).toMatchObject({
      boatId: null,
      startsAt: changedHostStartsAt,
    });
    expect(persisted.find((trip) => trip.id === mover.id)).toMatchObject({
      boatId: null,
      startsAt: moverStartsAt,
    });
  });
});
