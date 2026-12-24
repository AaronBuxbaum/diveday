import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  dateRequestOfferBookings,
  interests,
  peopleWithRemoved,
  personRoles,
  tripsWithDeleted,
} from "@/db/schema";
import { anonymizeDiver } from "@/features/records/anonymize";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson } from "@/test/rows";

const ctx = fileScopedShopContext({ history: true });

it("keeps the id-only offer booking link after erasure scrubs its date request", async () => {
  const { db, shop } = ctx;
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
    .limit(1);
  const [trip] = await db
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .where(eq(tripsWithDeleted.shopId, shop.id))
    .limit(1);
  if (!owner || !trip) throw new Error("setup: owner or trip missing");

  const diver = await insertPerson(db, shop.id, {
    fullName: "Diver to erase",
    email: "erase-offer@example.com",
  });

  const booking = await insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: diver.id });

  const [request] = await db
    .insert(interests)
    .values({
      shopId: shop.id,
      scope: "date",
      askedBy: "diver",
      personId: diver.id,
      interest: "reef dive",
      name: "Diver to erase",
      email: "erase-offer@example.com",
    })
    .returning({ id: interests.id });
  if (!request) throw new Error("setup: date request missing");

  const [offer] = await db
    .insert(interests)
    .values({
      shopId: shop.id,
      scope: "departure",
      askedBy: "diver",
      tripId: trip.id,
      parentInterestId: request.id,
      partySize: 1,
      offeredAt: nowDate(),
    })
    .returning({ id: interests.id });
  if (!offer) throw new Error("setup: offer missing");
  await db.insert(dateRequestOfferBookings).values({
    shopId: shop.id,
    interestId: offer.id,
    bookingId: booking.id,
  });

  const erased = await anonymizeDiver(db, {
    shopId: shop.id,
    personId: diver.id,
    actorPersonId: owner.id,
  });
  expect(erased.ok).toBe(true);

  const [scrubbedRequest] = await db
    .select({ name: interests.name, email: interests.email, message: interests.message })
    .from(interests)
    .where(eq(interests.id, request.id));
  expect(scrubbedRequest).toEqual({ name: null, email: null, message: null });

  const [link] = await db
    .select({
      interestId: dateRequestOfferBookings.interestId,
      bookingId: dateRequestOfferBookings.bookingId,
    })
    .from(dateRequestOfferBookings)
    .where(eq(dateRequestOfferBookings.bookingId, booking.id));
  expect(link).toEqual({ interestId: offer.id, bookingId: booking.id });

  const [erasedPerson] = await db
    .select({
      fullName: peopleWithRemoved.fullName,
      email: peopleWithRemoved.email,
      anonymizedAt: peopleWithRemoved.anonymizedAt,
    })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.id, diver.id));
  expect(erasedPerson).toMatchObject({ fullName: "[anonymized]", email: null });
  expect(erasedPerson?.anonymizedAt).not.toBeNull();
});
