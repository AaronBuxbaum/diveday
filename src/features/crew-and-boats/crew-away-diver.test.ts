import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { acknowledgeCrewAway } from "@/db/crew-and-boats/crew-away-acknowledgements";
import { crewAvailabilityBlocks, peopleWithRemoved, personRoles } from "@/db/schema/index";
import { tripPublicCrew } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { fileScopedShopContext } from "@/test/db";
import { diverCrewsWithAway, diverCrewWithAway } from "./crew-away-diver";

/**
 * **A diver is not promised an instructor who is away** (the diver's half).
 * Marcus marked himself away for the weekend while
 * rostered to teach Sunday, and the student's `/ready` read "Marcus ·
 * Instructor". The thread keeps his role and drops his name for a departure
 * he is away on; the staff surfaces say the rest.
 */

const ctx = fileScopedShopContext();

async function aCrewedDeparture() {
  const { db, shop } = ctx;
  for (const trip of await upcomingTripsWithCounts(db, shop.id)) {
    const crew = await tripPublicCrew(db, shop.id, trip.id);
    if (crew.length > 0) return { db, shop, trip, crew };
  }
  throw new Error("seed has no publicly crewed departure");
}

async function away(personId: string, startsOn: string, endsOn: string) {
  await ctx.db.insert(crewAvailabilityBlocks).values({
    shopId: ctx.shop.id,
    personId,
    createdByPersonId: personId,
    startsOn,
    endsOn,
    note: "Family trip",
  });
}

describe("diverCrewWithAway", () => {
  it("marks a named crew member away on a day the departure meets", async () => {
    const { db, shop, trip, crew } = await aCrewedDeparture();
    const [first] = crew;
    if (!first) throw new Error("expected a named crew member");
    const day = calendarDateInTimezone(trip.startsAt, shop.timezone);
    await away(first.personId, day, day);

    const marked = await diverCrewWithAway(db, shop.id, trip, shop.timezone);
    expect(marked.find((member) => member.personId === first.personId)?.away).toBe(true);
    for (const member of marked.filter((member) => member.personId !== first.personId)) {
      expect(member.away).toBe(false);
    }
    // Never the note: it is the crew member's own business.
    expect(JSON.stringify(marked)).not.toContain("Family trip");
  });

  // The desk asked, and they are working it anyway.
  it("drops the mark once a staffer says they are working it anyway, and still only a boolean leaves", async () => {
    const { db, shop, trip, crew } = await aCrewedDeparture();
    const [first] = crew;
    if (!first) throw new Error("expected a named crew member");
    const day = calendarDateInTimezone(trip.startsAt, shop.timezone);
    await away(first.personId, day, day);
    // Said by someone else: never the person about themself (security review).
    const [owner] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
      .limit(1);
    if (!owner) throw new Error("seeded owner missing");
    expect(
      await acknowledgeCrewAway(db, {
        shopId: shop.id,
        tripId: trip.id,
        personId: first.personId,
        actorPersonId: owner.id,
      }),
    ).toBe("saved");
    const marked = await diverCrewWithAway(db, shop.id, trip, shop.timezone);
    expect(marked.find((member) => member.personId === first.personId)?.away).toBe(false);
    expect(JSON.stringify(marked)).not.toContain("Family trip");
    expect(JSON.stringify(marked)).not.toContain("acknowledged");
  });

  it("marks nobody for days away that the departure does not meet on", async () => {
    const { db, shop, trip, crew } = await aCrewedDeparture();
    const [first] = crew;
    if (!first) throw new Error("expected a named crew member");
    await away(first.personId, "2099-01-01", "2099-01-02");
    const marked = await diverCrewWithAway(db, shop.id, trip, shop.timezone);
    expect(marked.every((member) => member.away === false)).toBe(true);
    expect(marked.map((member) => member.personId)).toEqual(crew.map((member) => member.personId));
  });

  it("answers for many departures what it answers for each, away on one day and not the next", async () => {
    const { db, shop } = ctx;
    const departures = await upcomingTripsWithCounts(db, shop.id);
    const { trip, crew } = await aCrewedDeparture();
    const [first] = crew;
    if (!first) throw new Error("expected a named crew member");
    const day = calendarDateInTimezone(trip.startsAt, shop.timezone);
    await away(first.personId, day, day);

    const together = await diverCrewsWithAway(db, shop.id, departures, shop.timezone);
    for (const departure of departures) {
      expect(together.get(departure.id) ?? []).toEqual(
        await diverCrewWithAway(db, shop.id, departure, shop.timezone),
      );
    }
    const marks = [...together.values()].flat().map((member) => member.away);
    expect(marks).toContain(true);
    expect(marks).toContain(false);
    const otherShop = "00000000-0000-4000-8000-000000000000";
    expect((await diverCrewsWithAway(db, otherShop, departures, shop.timezone)).size).toBe(0);
  });

  it("names nobody for another shop's departure", async () => {
    const { db, shop, trip } = await aCrewedDeparture();
    const otherShop = "00000000-0000-4000-8000-000000000000";
    expect(await diverCrewWithAway(db, otherShop, trip, shop.timezone)).toEqual([]);
  });
});
