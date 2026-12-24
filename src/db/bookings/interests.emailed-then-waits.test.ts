import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { interests, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { listBookableDivers } from "@/features/people/divers/store";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { createBooking } from "./bookings";
import { offerDepartureToDiver } from "./interest-offers";
import { askForDeparture, askForDepartureAsKnownDiver } from "./interests";

const ctx = fileScopedShopContext();

async function emailedTheDateThenItFilled() {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (row) => row.title === "Two-Tank Reef — Christ of the Abyss",
  );
  const [author] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.shopId, shop.id))
    .limit(1);
  if (!trip || !author) throw new Error("seeded trip or person missing");
  const [candidate] = await listBookableDivers(db, shop.id, trip.id, { query: "mail.example" });
  const email = candidate?.person.email;
  if (!candidate || !email) throw new Error("expected a bookable seeded diver");
  expect(
    await offerDepartureToDiver(
      db,
      {
        shopId: shop.id,
        shopSlug: shop.slug,
        tripId: trip.id,
        personId: candidate.person.id,
        createdByPersonId: author.id,
      },
      fakeEmail().provider,
    ),
  ).toBe("sent");
  const last = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Last Seat",
    email: "last.seat@example.com",
  });
  expect(last.ok).toBe(true);
  await db
    .update(tripsWithDeleted)
    .set({ capacity: trip.booked + 1 })
    .where(eq(tripsWithDeleted.id, trip.id));
  const waiting = async () =>
    (await db.select().from(interests).where(eq(interests.tripId, trip.id))).filter(
      (row) => row.personId === candidate.person.id,
    );
  return { db, shop, trip, person: { ...candidate.person, email }, waiting };
}

describe("a diver the shop emailed about a date, once that boat is full", () => {
  it("joins the wait list from the public trip page", async () => {
    const { db, shop, trip, person, waiting } = await emailedTheDateThenItFilled();
    await expect(
      askForDeparture(db, {
        shopId: shop.id,
        tripId: trip.id,
        fullName: person.fullName,
        email: person.email,
      }),
    ).resolves.toMatchObject({ reason: "already_waitlisted" });
    expect(await waiting()).toMatchObject([{ askedBy: "diver" }]);
  });

  it("is put on the wait list by the desk", async () => {
    const { db, shop, trip, person, waiting } = await emailedTheDateThenItFilled();
    await expect(
      askForDepartureAsKnownDiver(db, { shopId: shop.id, tripId: trip.id, personId: person.id }),
    ).resolves.toMatchObject({ reason: "already_waitlisted" });
    expect(await waiting()).toMatchObject([{ askedBy: "diver" }]);
  });
});
