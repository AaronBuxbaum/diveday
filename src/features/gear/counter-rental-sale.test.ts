import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import type { NewOrderLineItem } from "@/db/money/orders";
import { gearReservations, orders } from "@/db/schema/index";
import {
  person,
  rentalShop,
  staffer,
  TODAY,
  unit,
} from "@/test/substrate-fixtures/db/gear-counter-rentals-test-fixtures";
import { getCounterRentalTicket } from "./counter-rental-reads";
import { createPaidCounterRental } from "./counter-rental-sale";

const line = (label: string): NewOrderLineItem => ({
  kind: "rental",
  description: label,
  quantity: 1,
  unitAmountCents: 1_500,
});

async function counter() {
  const { db, shop } = await rentalShop();
  const ana = await person(db, shop.id, "Ana Walk-In");
  const crew = await staffer(db, shop.id);
  const bcd = await unit(db, shop.id, "BCD #1");
  const rental = {
    shopId: shop.id,
    personId: ana.id,
    gearItemIds: [bcd.id],
    reservedFrom: TODAY,
    reservedUntil: TODAY,
    todayLocal: TODAY,
  };
  const payment = {
    collection: "cash" as const,
    createdByPersonId: crew.id,
    linesFor: (units: readonly { label: string }[]) => units.map((lent) => line(lent.label)),
  };
  return { db, shop, ana, rental, payment };
}

const lent = (db: AppDb) => db.select({ id: gearReservations.id }).from(gearReservations);
const taken = (db: AppDb) => db.select().from(orders);

describe("createPaidCounterRental", () => {
  it("lends the gear, records the cash and links the two", async () => {
    const { db, shop, ana, rental, payment } = await counter();
    const outcome = await createPaidCounterRental(db, rental, payment);
    if (!outcome.ok) throw new Error(outcome.reason);
    expect(outcome.payment).toBe("recorded");

    const [order] = await taken(db);
    expect(order).toMatchObject({
      status: "paid",
      collection: "cash",
      totalCents: 1_500,
      personId: ana.id,
    });
    const ticket = await getCounterRentalTicket(db, shop.id, outcome.ticketId);
    expect(ticket?.orderId).toBe(order?.id);
  });

  it("keeps neither the gear nor the cash when the two cannot be linked", async () => {
    const { db, rental, payment } = await counter();
    await db.execute(
      sql`create function refuse_link() returns trigger language plpgsql as $$ begin raise exception 'no link today'; end $$`,
    );
    await db.execute(
      sql`create trigger refuse_link before update on gear_reservations for each row execute function refuse_link()`,
    );
    await expect(createPaidCounterRental(db, rental, payment)).rejects.toThrow();
    expect(await lent(db)).toEqual([]);
    expect(await taken(db)).toEqual([]);

    await db.execute(sql`drop trigger refuse_link on gear_reservations`);
    expect((await createPaidCounterRental(db, rental, payment)).ok).toBe(true);
    expect(await taken(db)).toHaveLength(1);
  });

  it("takes no money for gear somebody else already has", async () => {
    const { db, shop, rental, payment } = await counter();
    expect((await createPaidCounterRental(db, rental, payment)).ok).toBe(true);
    const ben = await person(db, shop.id, "Ben Walk-In");
    const [unitId] = rental.gearItemIds;
    expect(await createPaidCounterRental(db, { ...rental, personId: ben.id }, payment)).toEqual({
      ok: false,
      reason: "unit_unavailable",
      unitId,
    });
    expect(await taken(db)).toHaveLength(1);
  });

  it("still lends the gear when the payment is refused, and says so", async () => {
    const { db, ana, rental, payment } = await counter();
    const outcome = await createPaidCounterRental(db, rental, {
      ...payment,
      createdByPersonId: ana.id,
    });
    expect(outcome).toMatchObject({ ok: true, payment: "refused" });
    expect(await lent(db)).toHaveLength(1);
    expect(await taken(db)).toEqual([]);
  });

  it("records nothing when no line has a price", async () => {
    const { db, rental, payment } = await counter();
    const outcome = await createPaidCounterRental(db, rental, { ...payment, linesFor: () => [] });
    expect(outcome).toMatchObject({ ok: true, payment: "none" });
    expect(await taken(db)).toEqual([]);
  });
});
