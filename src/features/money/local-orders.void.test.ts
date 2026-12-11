import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { createPerson } from "@/db/people/people";
import { activityEventsAllAudiences, orders } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { createLocalOrder, voidLocalOrder } from "./local-orders";

const context = fileScopedShopContext();

it("leaves a staff-only line on the payer's record when an order is voided", async () => {
  const { db, shop } = context;
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const payer = await createPerson(db, {
    shopId: shop.id,
    fullName: "Voided order diver",
    email: "voided-order@example.com",
    phone: null,
    origin: "counter",
  });
  const created = await createLocalOrder(db, {
    shopId: shop.id,
    personId: payer.id,
    actorPersonId: owner,
    attemptId: randomUUID(),
    currency: "usd",
    description: "Rental",
    lineItems: [
      { kind: "rental" as const, description: "BCD rental", quantity: 1, unitAmountCents: 10000 },
    ],
  });
  if (!created.ok) throw new Error("expected the order to open");
  const lines = () =>
    db
      .select({
        orderId: activityEventsAllAudiences.orderId,
        actor: activityEventsAllAudiences.actorPersonId,
        audience: activityEventsAllAudiences.audience,
      })
      .from(activityEventsAllAudiences)
      .where(
        and(
          eq(activityEventsAllAudiences.subjectPersonId, payer.id),
          eq(activityEventsAllAudiences.code, "local_order_voided"),
        ),
      );
  expect(await lines()).toEqual([]);
  expect(
    await voidLocalOrder(db, { shopId: shop.id, orderId: created.order.id, actorPersonId: owner }),
  ).toMatchObject({ ok: true });
  expect(await lines()).toEqual([{ orderId: created.order.id, actor: owner, audience: "staff" }]);
  const [voided] = await db
    .select({ status: orders.status, voidedAt: orders.voidedAt })
    .from(orders)
    .where(eq(orders.id, created.order.id));
  expect(voided?.status).toBe("void");
  expect(voided?.voidedAt).toBeInstanceOf(Date);
  expect(
    await voidLocalOrder(db, { shopId: shop.id, orderId: created.order.id, actorPersonId: owner }),
  ).toMatchObject({ ok: false });
  expect(await lines()).toHaveLength(1);
});

it("refuses to void an order that does not exist", async () => {
  const { db, shop } = context;
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  expect(
    await voidLocalOrder(db, { shopId: shop.id, orderId: randomUUID(), actorPersonId: owner }),
  ).toMatchObject({ ok: false });
});
