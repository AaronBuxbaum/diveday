import { type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { seededShopContext } from "@/test/db";

let db: AppDb;

async function historySeed() {
  ({ db } = await seededShopContext({ history: true }));
}

async function orderIn(status: string): Promise<string> {
  const result = (await db.execute(
    sql`select id from orders where status = ${status} limit 1`,
  )) as unknown as { rows: { id: string }[] };
  const id = result.rows[0]?.id;
  if (!id) throw new Error(`the history seed holds no ${status} order`);
  return id;
}

async function refusedBy(constraint: string, query: SQL) {
  const failure = await db.execute(query).then(
    () => null,
    (error: { cause?: { constraint?: string; message?: string }; message?: string }) => error,
  );
  expect(failure?.cause?.constraint ?? failure?.cause?.message ?? failure?.message).toContain(
    constraint,
  );
}

describe("orders refuse a status its stamps and amounts contradict", () => {
  it("refuses a void order with no void time, and a void time on a live order", async () => {
    await historySeed();
    await refusedBy(
      "orders_void_stamped",
      sql`update orders set voided_at = null where id = ${await orderIn("void")}`,
    );
    await refusedBy(
      "orders_void_stamped",
      sql`update orders set voided_at = now() where id = ${await orderIn("open")}`,
    );
  });

  it("refuses money taken with no time it was paid", async () => {
    await historySeed();
    for (const status of ["paid", "partly_refunded", "refunded"]) {
      await refusedBy(
        "orders_paid_stamped",
        sql`update orders set paid_at = null where id = ${await orderIn(status)}`,
      );
    }
  });

  it("refuses money given back with no time it was given", async () => {
    await historySeed();
    for (const status of ["partly_refunded", "refunded"]) {
      await refusedBy(
        "orders_refunded_stamped",
        sql`update orders set refunded_at = null where id = ${await orderIn(status)}`,
      );
    }
  });

  it("refuses a refunded order that still holds money, or gave none back", async () => {
    await historySeed();
    await refusedBy(
      "orders_refunded_holds_nothing",
      sql`update orders set amount_paid_cents = 1 where id = ${await orderIn("refunded")}`,
    );
    await refusedBy(
      "orders_refunded_gave_money_back",
      sql`update orders set refunded_cents = 0 where id = ${await orderIn("refunded")}`,
    );
  });

  it("refuses a part-refunded order that holds nothing or gave nothing back", async () => {
    await historySeed();
    const id = await orderIn("partly_refunded");
    await refusedBy(
      "orders_partly_refunded_holds_money",
      sql`update orders set amount_paid_cents = 0, tip_cents = 0 where id = ${id}`,
    );
    await refusedBy(
      "orders_partly_refunded_holds_money",
      sql`update orders set refunded_cents = 0 where id = ${id}`,
    );
  });
});

describe("booking_checkouts refuse a completion without its time", () => {
  it("refuses a completed checkout with no completion time, and a time on a pending one", async () => {
    await historySeed();
    await refusedBy(
      "booking_checkouts_completed_stamped",
      sql`update booking_checkouts set completed_at = null where status = 'completed'`,
    );
    await refusedBy(
      "booking_checkouts_completed_stamped",
      sql`update booking_checkouts set completed_at = now() where status = 'pending'`,
    );
  });
});
