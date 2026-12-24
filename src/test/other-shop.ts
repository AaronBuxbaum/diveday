import { randomUUID } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import { expect } from "vitest";
import type { AppDb } from "@/db/client";
import { createPerson } from "@/db/people/people";
import { bookings, shops, tripsWithDeleted } from "@/db/schema";
import { toEmail } from "@/lib/people/email";
import { nowDate } from "@/lib/time/clock";

export async function otherShop(db: AppDb) {
  const [shop] = await db
    .insert(shops)
    .values({ name: "Other Reef", slug: `other-${randomUUID()}`, timezone: "UTC" })
    .returning();
  if (!shop) throw new Error("other shop insert returned no row");
  const person = await createPerson(db, {
    shopId: shop.id,
    fullName: "Other Diver",
    email: toEmail(`${randomUUID()}@example.com`),
    phone: null,
    origin: "counter",
    roles: ["diver", "divemaster"],
  });
  const startsAt = new Date(nowDate().getTime() + 7 * 86_400_000);
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId: shop.id,
      title: "Other reef",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 3_600_000),
      capacity: 4,
      priceCents: 10_000,
    })
    .returning();
  if (!trip) throw new Error("other trip insert returned no row");
  const [booking] = await db
    .insert(bookings)
    .values({ shopId: shop.id, tripId: trip.id, personId: person.id, bookedAs: "diver" })
    .returning();
  if (!booking) throw new Error("other booking insert returned no row");
  return { shop, person, trip, booking };
}

export async function refusedBy(db: AppDb, constraint: string, query: SQL) {
  await db.execute(sql`savepoint before_refusal`);
  const failure = await db.execute(query).then(
    () => null,
    (error: { cause?: { constraint?: string; message?: string }; message?: string }) => error,
  );
  await db.execute(sql`rollback to savepoint before_refusal`);
  expect(failure?.cause?.constraint ?? failure?.cause?.message ?? failure?.message).toContain(
    constraint,
  );
}
