import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  confirmBookingIdentity,
  createBooking,
  createBookingParty,
  splitBookingIdentity,
} from "@/db/bookings/bookings";
import { activityEvents, bookings, tripAssignments, trips } from "@/db/schema/index";
import { callDayBlowout, callTripBlowout } from "@/db/trips/blowouts";
import { listDepartureNotes, sendDepartureNote } from "@/db/trips/departure-notes";
import {
  cancelFutureSeriesTrips,
  cancelOffCadenceSeriesTrips,
  changeTripCrewOutcome,
  createTrip,
  createTripSeries,
  editSeriesCadence,
  listStaff,
  moveTripCrewMember,
} from "@/db/trips/trips";
import { swapTripCrew } from "@/db/trips/trips-crew-swap";
import { claimPartySeat, issuePartySeatClaims } from "@/features/bookings/seat-claims/store";
import { repointHeldBooking } from "@/features/people/identity-repoint";
import { mustExist } from "@/lib/platform/must-exist";
import { EVERY_WEEKDAY, weekdaySetFrom } from "@/lib/trips/recurrence";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { insertPerson } from "@/test/rows";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();
const at = (hour: number) => new Date(Date.UTC(2030, 8, 14, hour));

let shopId: string;
let actorPersonId: string;
beforeEach(async () => {
  shopId = ctx.shop.id;
  actorPersonId = await seededStaffPersonId(ctx.db, shopId, SEEDED_OWNER_EMAIL);
});

async function boat(title = "Morning reef", hour = 12) {
  const trip = await createTrip(ctx.db, {
    shopId,
    title,
    startsAt: at(hour),
    endsAt: at(hour + 3),
    capacity: 8,
  });
  return mustExist(trip, "the departure just added").id;
}

async function crewMember() {
  const staff = await listStaff(ctx.db, shopId);
  return mustExist(
    staff.find((entry) => entry.person.id !== actorPersonId),
    "another seeded staffer",
  ).person;
}

async function linesOf(tripId: string) {
  const rows = await ctx.db
    .select({ code: activityEvents.code })
    .from(activityEvents)
    .where(eq(activityEvents.tripId, tripId));
  return rows.map((row) => row.code).sort();
}

async function statusOf(tripId: string) {
  const [trip] = await ctx.db
    .select({ status: trips.status })
    .from(trips)
    .where(eq(trips.id, tripId));
  return trip?.status;
}

async function aboard(tripId: string) {
  const crew = await ctx.db
    .select({ personId: tripAssignments.personId })
    .from(tripAssignments)
    .where(eq(tripAssignments.tripId, tripId));
  return crew.map((row) => row.personId);
}

async function seat(bookingId: string) {
  const [row] = await ctx.db.select().from(bookings).where(eq(bookings.id, bookingId));
  return mustExist(row, "the seat");
}

async function refuseLines() {
  await ctx.db.execute(
    sql`create function refuse_line() returns trigger language plpgsql as $$ begin raise exception 'no line today'; end $$`,
  );
  await ctx.db.execute(
    sql`create trigger refuse_line before insert on activity_events for each row execute function refuse_line()`,
  );
}

async function heldSeat(tripId: string) {
  const matched = await insertPerson(ctx.db, shopId, { fullName: "Jo Harbor" });
  const namesake = await insertPerson(ctx.db, shopId, { fullName: "Jo Harbor" });
  const outcome = await createBooking(ctx.db, {
    actor: "staff",
    shopId,
    tripId,
    personId: matched.id,
    fromNameMatch: { typedName: "Jo Harbor" },
  });
  if (!outcome.ok) throw new Error(outcome.reason);
  expect(outcome.identityUnconfirmed).toBe(true);
  return { bookingId: outcome.bookingId, matchedId: matched.id, namesakeId: namesake.id };
}

describe("a departure's trail line and the act it tells of", () => {
  it("puts crew on, moves them and takes them off with a line each", async () => {
    const [morning, evening, crew] = [
      await boat(),
      await boat("Night dive", 20),
      await crewMember(),
    ];
    const on = { operation: "assign" as const, personId: crew.id };
    const by = { actorPersonId };
    expect((await changeTripCrewOutcome(ctx.db, shopId, morning, on, by)).ok).toBe(true);
    expect((await changeTripCrewOutcome(ctx.db, shopId, morning, on, by)).ok).toBe(true);
    expect(await linesOf(morning)).toEqual(["crew_assigned"]);

    const move = { personId: crew.id, fromTripId: morning, toTripId: evening };
    expect((await moveTripCrewMember(ctx.db, shopId, move, by)).ok).toBe(true);
    expect(await linesOf(morning)).toEqual(["crew_assigned", "crew_removed"]);
    expect(await linesOf(evening)).toEqual(["crew_assigned"]);

    const off = { operation: "unassign" as const, personId: crew.id };
    expect((await changeTripCrewOutcome(ctx.db, shopId, morning, off, by)).ok).toBe(true);
    expect(await linesOf(morning)).toEqual(["crew_assigned", "crew_removed"]);
  });

  it("names who joined when a request for a place is approved", async () => {
    const [trip, crew] = [await boat(), await crewMember()];
    const swap = { tripId: trip, onPersonId: crew.id, offPersonId: actorPersonId };
    expect((await swapTripCrew(ctx.db, shopId, swap, { actorPersonId })).ok).toBe(true);
    expect(await linesOf(trip)).toEqual(["crew_assigned"]);
  });

  it("changes no crew when the line cannot be written", async () => {
    const [morning, evening, crew] = [
      await boat(),
      await boat("Night dive", 20),
      await crewMember(),
    ];
    const on = { operation: "assign" as const, personId: crew.id };
    const by = { actorPersonId };
    await changeTripCrewOutcome(ctx.db, shopId, morning, on, by);
    await refuseLines();
    await expect(changeTripCrewOutcome(ctx.db, shopId, evening, on, by)).rejects.toThrow();
    const move = { personId: crew.id, fromTripId: morning, toTripId: evening };
    await expect(moveTripCrewMember(ctx.db, shopId, move, by)).rejects.toThrow();
    const off = { operation: "unassign" as const, personId: crew.id };
    await expect(changeTripCrewOutcome(ctx.db, shopId, morning, off, by)).rejects.toThrow();
    expect(await aboard(morning)).toEqual([crew.id]);
    expect(await aboard(evening)).toEqual([]);
  });

  it("calls a boat off with one line, however often the call is resumed", async () => {
    const trip = await boat();
    const { provider } = fakeEmail();
    const call = { shopId, tripId: trip, calledByPersonId: actorPersonId, provider };
    expect(await callTripBlowout(ctx.db, call)).toMatchObject({ ok: true, resumed: false });
    expect(await callTripBlowout(ctx.db, call)).toMatchObject({ ok: true, resumed: true });
    expect(await linesOf(trip)).toEqual(["blowout_called"]);
  });

  it("leaves a boat running, and tells nobody, when the line cannot be written", async () => {
    const [trip, other] = [await boat(), await boat("Night dive", 20)];
    const booked = await createBooking(ctx.db, {
      actor: "staff",
      shopId,
      tripId: trip,
      fullName: "Ada Storm",
      email: "ada.storm@example.com",
    });
    expect(booked.ok).toBe(true);
    const { provider, sent } = fakeEmail();
    const by = { shopId, calledByPersonId: actorPersonId, provider };
    await refuseLines();
    await expect(callTripBlowout(ctx.db, { ...by, tripId: trip })).rejects.toThrow();
    const day = await callDayBlowout(ctx.db, { ...by, tripIds: [trip, other] });
    expect(day.map((row) => row.outcome)).toEqual([
      { ok: false, reason: "failed" },
      { ok: false, reason: "failed" },
    ]);
    expect([await statusOf(trip), await statusOf(other)]).toEqual(["scheduled", "scheduled"]);
    expect(sent).toEqual([]);
  });

  it("says a run stopped on each date it took off the board", async () => {
    const series = await createTripSeries(ctx.db, {
      shopId,
      title: "Daily reef",
      capacity: 8,
      plannedDives: 2,
      frequency: "weekly",
      intervalWeeks: 1,
      weekdays: EVERY_WEEKDAY,
      anchorDate: "2030-09-14",
      endsOn: "2030-09-15",
      timeZone: ctx.shop.timezone,
      template: { startsAt: at(12), endsAt: at(15) },
    });
    const run = mustExist(series, "the run just added");
    await cancelFutureSeriesTrips(ctx.db, {
      shopId,
      seriesId: run.series.id,
      calledByPersonId: actorPersonId,
      provider: fakeEmail().provider,
    });
    expect(run.trips.length).toBeGreaterThan(0);
    for (const date of run.trips) expect(await linesOf(date.id)).toEqual(["series_cancelled"]);
  });

  it("says a dropped weekday is only that date, not the whole run", async () => {
    const series = await createTripSeries(ctx.db, {
      shopId,
      title: "Daily reef",
      capacity: 8,
      plannedDives: 2,
      frequency: "weekly",
      intervalWeeks: 1,
      weekdays: EVERY_WEEKDAY,
      anchorDate: "2030-09-14",
      endsOn: "2030-09-20",
      timeZone: ctx.shop.timezone,
      template: { startsAt: at(12), endsAt: at(15) },
    });
    const { id: seriesId } = mustExist(series, "the run just added").series;
    await editSeriesCadence(ctx.db, shopId, seriesId, {
      intervalWeeks: 1,
      weekdays: weekdaySetFrom([0, 1, 3, 4, 5, 6]),
      endsOn: "2030-09-20",
    });
    const off = await cancelOffCadenceSeriesTrips(ctx.db, {
      shopId,
      seriesId,
      calledByPersonId: actorPersonId,
      provider: fakeEmail().provider,
    });
    expect(off.cancelled).toBe(1);
    expect(await linesOf(mustExist(off.tripIds[0], "the dropped date"))).toEqual([
      "series_date_dropped",
    ]);
  });

  it("remembers whom a note reached when its line cannot be written", async () => {
    const trip = await boat();
    const ada = { fullName: "Ada Storm", email: "ada.storm@example.com" };
    await createBooking(ctx.db, { actor: "staff", shopId, tripId: trip, ...ada });
    await refuseLines();
    const { provider, sent } = fakeEmail();
    await expect(
      sendDepartureNote(
        ctx.db,
        { shopId, tripId: trip, body: "Meet at the fuel dock", actorPersonId },
        { emailProvider: provider },
      ),
    ).rejects.toThrow();
    expect(sent).toHaveLength(1);
    expect(await listDepartureNotes(ctx.db, shopId, trip)).toMatchObject([{ delivered: 1 }]);
  });

  it("seats nobody when the line cannot be written", async () => {
    const trip = await boat();
    const trail = { actorPersonId, code: "seat_added" as const };
    const ask = { actor: "staff" as const, shopId, tripId: trip, trail };
    expect((await createBooking(ctx.db, { ...ask, fullName: "Ada Storm" })).ok).toBe(true);
    const family = [
      { ...ask, fullName: "Ben Gale" },
      { ...ask, fullName: "Cy Gale" },
    ];
    expect((await createBookingParty(ctx.db, family)).ok).toBe(true);
    expect(await linesOf(trip)).toEqual(["seat_added", "seat_added", "seat_added"]);

    await refuseLines();
    await expect(createBooking(ctx.db, { ...ask, fullName: "Di Squall" })).rejects.toThrow();
    await expect(
      createBookingParty(ctx.db, [
        { ...ask, fullName: "Ed Squall" },
        { ...ask, fullName: "Flo Squall" },
      ]),
    ).rejects.toThrow();
    const seats = await ctx.db
      .select({ id: bookings.id })
      .from(bookings)
      .where(and(eq(bookings.tripId, trip), eq(bookings.shopId, shopId)));
    expect(seats).toHaveLength(3);
  });

  it("keeps a held seat held when the line cannot be written", async () => {
    const trip = await boat();
    const { bookingId, matchedId, namesakeId } = await heldSeat(trip);
    await refuseLines();
    const ask = { shopId, bookingId, actorPersonId };
    await expect(confirmBookingIdentity(ctx.db, ask)).rejects.toThrow();
    await expect(
      splitBookingIdentity(ctx.db, { ...ask, fullName: "Joanna Harbour", adultAttested: true }),
    ).rejects.toThrow();
    await expect(repointHeldBooking(ctx.db, { ...ask, toPersonId: namesakeId })).rejects.toThrow();
    expect(await seat(bookingId)).toMatchObject({
      personId: matchedId,
      identityUnconfirmedAt: expect.any(Date),
    });
  });

  it("keeps a party seat unclaimed when the line cannot be written", async () => {
    const trip = await boat();
    const party = await createBookingParty(ctx.db, [
      { actor: "public", shopId, tripId: trip, fullName: "Orla Lead", email: "orla@example.com" },
      { actor: "public", shopId, tripId: trip, fullName: "Milo Member" },
    ]);
    if (!party.ok) throw new Error(party.reason);
    const lead = mustExist(party.bookings[0], "the lead's seat");
    const [open] = await issuePartySeatClaims(ctx.db, { shopId, leadBookingId: lead.bookingId });
    const token = mustExist(open?.claim, "the member's claim link").token;
    const claim = { token, fullName: "Milo Reyes", email: "milo@example.com" };
    await refuseLines();
    await expect(claimPartySeat(ctx.db, claim)).rejects.toThrow();
    expect((await seat(mustExist(open, "the member's seat").bookingId)).claimedAt).toBeNull();
    await ctx.db.execute(sql`drop trigger refuse_line on activity_events`);
    expect((await claimPartySeat(ctx.db, claim)).ok).toBe(true);
    expect(await linesOf(trip)).toContain("seat_claimed");
  });
});
