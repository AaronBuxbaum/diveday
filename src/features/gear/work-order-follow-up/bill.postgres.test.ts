import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { orders } from "@/db/schema/index";
import { describePostgres, holdRowLock, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { raceShop } from "@/test/postgres-shop";
import { staffer } from "@/test/substrate-fixtures/db/gear-counter-rentals-test-fixtures";
import { recordWorkOrderCounterPayment } from "./bill";
import { diver, LINES, piece, readyTicket } from "./store.test-support";

describePostgres("recordWorkOrderCounterPayment under real concurrency", () => {
  it("takes the cash once when two taps land together", async () => {
    const pg = await postgresTestDb();
    const shop = await raceShop(pg.db);
    const crew = await staffer(pg.db, shop.id);
    const maya = await diver(pg.db, shop.id, "Maya Bill");
    const reg = await piece(pg.db, shop.id, maya.id);
    const ticket = await readyTicket(pg.db, {
      shopId: shop.id,
      personId: maya.id,
      pieceId: reg.id,
    });

    const gate = await holdRowLock(
      pg,
      sql`select id from work_orders where id = ${ticket.id} for update`,
    );
    const taps = [1, 2].map(() =>
      recordWorkOrderCounterPayment(pg.connect(), {
        shopId: shop.id,
        workOrderId: ticket.id,
        actorPersonId: crew.id,
        collection: "cash",
        description: "Service ticket",
        lineItems: LINES,
      }),
    );
    await waitForLockWaiters(pg.db, taps.length);
    await gate.release();

    const outcomes = await Promise.all(taps);
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    expect(outcomes).toContainEqual({ ok: false, reason: "already_billed" });
    const taken = await pg.db
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.shopId, shop.id));
    expect(taken).toEqual([{ status: "paid" }]);
  });
});
