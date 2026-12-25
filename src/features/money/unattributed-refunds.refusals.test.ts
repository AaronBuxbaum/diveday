import "@/test/harness";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { paymentOperationIntents } from "@/db/schema";
import { firstRow } from "@/lib/platform/must-exist";
import { fileScopedShopContext } from "@/test/db";
import { withRacingStatement } from "@/test/racing-statement";
import { DEPOSIT_CENTS, openMoneyWorld } from "@/test/seat-money-world";
import { attributeUnattributedRefund, listUnattributedRefunds } from "./unattributed-refunds";

const ctx = fileScopedShopContext();

async function refundOfNoOnesSeat() {
  const world = await openMoneyWorld(ctx, { seats: ["ana", "ben"] });
  await world.payOnline(ctx.db, "deposit", 2 * DEPOSIT_CENTS);
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
  const parked = firstRow(
    await listUnattributedRefunds(ctx.db, world.shopId),
    "the refund no seat is named for",
  );
  const match = {
    shopId: world.shopId,
    intentId: parked.intentId,
    actorPersonId: randomUUID(),
    target: { bookingId: world.seatIds.ana },
  };
  return { world, match };
}

it("lists nothing for a shop id that is not one", async () => {
  expect(await listUnattributedRefunds(ctx.db, "not-a-shop")).toEqual([]);
});

it("takes no money off a seat when another tap used the refund up first", async () => {
  const { world, match } = await refundOfNoOnesSeat();
  const racing = withRacingStatement(
    ctx.db,
    /from "payment_operation_intents".* for (no key )?update/s,
    (executor) =>
      executor
        .update(paymentOperationIntents)
        .set({ status: "succeeded" })
        .where(eq(paymentOperationIntents.id, match.intentId)),
  );
  expect(await attributeUnattributedRefund(racing, match)).toEqual({ status: "not_found" });
  expect((await world.books(ctx.db)).seats.ana).toMatchObject({
    status: "deposit_paid",
    heldCents: DEPOSIT_CENTS,
  });
});
