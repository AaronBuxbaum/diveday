import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  boats,
  bookings,
  cards,
  diveSites,
  peopleWithRemoved,
  tripAssignments,
  tripDives,
  tripsWithDeleted,
} from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { DAY_MS, HOUR_MS, nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { departuresOpenToDivers } from "./open-departures";

const ctx = fileScopedShopContext();

async function departure(title: string, plannedDives = 1) {
  const startsAt = new Date(nowMs() + 20 * DAY_MS);
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 12,
    plannedDives,
  });
  if (!trip) throw new Error(`createTrip refused ${title}`);
  return trip.id;
}

async function diver(fullName: string) {
  const [person] = await ctx.db
    .insert(peopleWithRemoved)
    .values({ shopId: ctx.shop.id, fullName })
    .returning({ id: peopleWithRemoved.id });
  if (!person) throw new Error("person insert failed");
  return person.id;
}

async function onHull(
  title: string,
  hull: { capacity: number; certifiedPassengers?: number },
  aboard: { crew: number; divers: number },
) {
  const tripId = await departure(title);
  const [boat] = await ctx.db
    .insert(boats)
    .values({ shopId: ctx.shop.id, name: `${title} hull`, ...hull })
    .returning({ id: boats.id });
  if (!boat) throw new Error("boat insert failed");
  await ctx.db
    .update(tripsWithDeleted)
    .set({ boatId: boat.id })
    .where(eq(tripsWithDeleted.id, tripId));
  const staff = (await listStaff(ctx.db, ctx.shop.id)).slice(0, aboard.crew);
  expect(staff).toHaveLength(aboard.crew);
  if (aboard.crew > 0)
    await ctx.db
      .insert(tripAssignments)
      .values(staff.map(({ person }) => ({ shopId: ctx.shop.id, tripId, personId: person.id })));
  for (let index = 0; index < aboard.divers; index += 1)
    await ctx.db.insert(bookings).values({
      bookedAs: "diver",
      shopId: ctx.shop.id,
      tripId,
      personId: await diver(`${title} ${index}`),
    });
  return tripId;
}

const card = (personId: string, values: Partial<typeof cards.$inferInsert>) =>
  ctx.db.insert(cards).values({
    kind: "level",
    shopId: ctx.shop.id,
    personId,
    agency: "padi",
    identifier: `${values.kind ?? "level"}-${personId.slice(0, 8)}`,
    status: "verified",
    reviewedAt: nowDate(),
    reviewedByPersonId: personId,
    ...values,
  });

const openFor = async (tripIds: string[], personIds: string[]) => {
  const open = await departuresOpenToDivers(ctx.db, { shopId: ctx.shop.id, tripIds, personIds });
  return personIds.map((id) => tripIds.map((tripId) => open.get(id)?.has(tripId) ?? false));
};

describe("the batched answer to who may book which boat", () => {
  it("counts each hull's own crew and certificate, not a neighbor's", async () => {
    const full = await onHull("Crew fills it", { capacity: 4 }, { crew: 2, divers: 2 });
    const room = await onHull("One place left", { capacity: 4 }, { crew: 1, divers: 2 });
    const certificate = await onHull(
      "Certificate reached",
      { capacity: 20, certifiedPassengers: 2 },
      { crew: 0, divers: 2 },
    );
    const noHull = await departure("No hull");
    expect(await openFor([full, room, certificate, noHull], [await diver("Next Diver")])).toEqual([
      [false, true, false, true],
    ]);
  });

  it("asks each diver for the second dive's card, and never lends one diver another's", async () => {
    const wall = await departure("Reef then wall", 2);
    const reef = await departure("Reef only", 2);
    const [deepSite] = await ctx.db
      .insert(diveSites)
      .values({
        shopId: ctx.shop.id,
        name: "The deep wall",
        slug: "the-deep-wall",
        minimumCertificationLevel: "advanced_open_water",
        requiredSpecialties: ["deep"],
      })
      .returning({ id: diveSites.id });
    if (!deepSite) throw new Error("site insert failed");
    await ctx.db.delete(tripDives).where(eq(tripDives.tripId, wall));
    await ctx.db.insert(tripDives).values([
      { tripId: wall, diveNumber: 1 },
      { tripId: wall, diveNumber: 2, diveSiteId: deepSite.id },
    ]);
    const [deep, advanced, open] = [
      await diver("Dee Deep"),
      await diver("Avery Advanced"),
      await diver("Owen Open"),
    ];
    await card(deep, { level: "advanced_open_water" });
    await card(deep, { kind: "specialty", specialty: "deep" });
    await card(advanced, { level: "advanced_open_water" });
    await card(open, { level: "open_water" });
    expect(await openFor([wall, reef], [open, deep, advanced])).toEqual([
      [false, true],
      [true, true],
      [false, true],
    ]);
  });
});
