import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { orders, peopleWithRemoved } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

beforeEach(async () => {
  const [payer] = await ctx.db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.shopId, ctx.shop.id))
    .limit(1);
  if (!payer) throw new Error("demo person missing");
  await ctx.db.insert(orders).values({
    shopId: ctx.shop.id,
    personId: payer.id,
    createdByPersonId: payer.id,
    currency: "usd",
    totalCents: 3_000,
    stripeAccountId: "acct_named",
    stripeCustomerId: "cus_named",
    stripeInvoiceId: "in_named",
  });
});

const taken = new Error("the row was taken");

const refusedBy = async (columns: {
  kind: string;
  checkout?: string;
  order?: string;
  held: string;
}) => {
  const { kind, checkout = "null", order = "null", held } = columns;
  return ctx.db
    .transaction(async (tx) => {
      await tx.execute(sql`
        insert into booking_payment_events (shop_id, booking_id, status, currency, operation, manual_held_cents, occurred_at, source_kind, checkout_id, order_id, source_held_cents)
        select seat.shop_id, seat.id, 'unpaid', 'usd', 'manual_mark', 0, now(), ${sql.raw(`${kind}, ${checkout}, ${order}, ${held}`)}
        from bookings seat where seat.shop_id = ${ctx.shop.id} limit 1`);
      throw taken;
    })
    .catch((error: Error & { cause?: { constraint?: string; message?: string } }) =>
      error === taken ? null : (error.cause?.constraint ?? error.cause?.message ?? "refused"),
    );
};

const someCheckout = "(select id from booking_checkouts where shop_id = seat.shop_id limit 1)";
const someOrder = "(select id from orders where shop_id = seat.shop_id limit 1)";

describe("what a seat's payment entry may say about its source", () => {
  it.each([
    ["an entry from the release before", { kind: "null", held: "null" }],
    ["a checkout", { kind: "'checkout'", checkout: someCheckout, held: "3000" }],
    ["an order", { kind: "'order'", order: someOrder, held: "0" }],
    ["cash", { kind: "'hand'", held: "3000" }],
    ["a hand deposit nobody stated the amount of", { kind: "'hand'", held: "null" }],
    ["a decision", { kind: "'decision'", held: "0" }],
  ])("takes %s", async (_what, columns) => {
    expect(await refusedBy(columns)).toBeNull();
  });

  it.each([
    ["a checkout that is not named", { kind: "'checkout'", held: "3000" }],
    ["an order that is not named", { kind: "'order'", held: "3000" }],
    ["cash that names a checkout", { kind: "'hand'", checkout: someCheckout, held: "0" }],
    ["an order named with no kind", { kind: "null", order: someOrder, held: "null" }],
  ])("refuses %s", async (_what, columns) => {
    expect(await refusedBy(columns)).toBe("booking_payment_events_source_named");
  });

  it.each([
    ["a checkout with no amount", { kind: "'checkout'", checkout: someCheckout, held: "null" }],
    ["an order below nothing", { kind: "'order'", order: someOrder, held: "-1" }],
    ["cash below nothing", { kind: "'hand'", held: "-1" }],
    ["a package that holds money", { kind: "'dive_package'", held: "3000" }],
    ["a decision with no amount", { kind: "'decision'", held: "null" }],
    ["an amount with no kind", { kind: "null", held: "3000" }],
  ])("refuses %s", async (_what, columns) => {
    expect(await refusedBy(columns)).toBe("booking_payment_events_source_held");
  });
});
