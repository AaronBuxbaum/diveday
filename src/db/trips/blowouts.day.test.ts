import { and, eq, inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordRollCall } from "@/db/boarding/manifests";
import { createBookingParty } from "@/db/bookings/bookings";
import { crewNotices, peopleWithRemoved, tripsWithDeleted as tripsTable } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import {
  callDayBlowout,
  callTripBlowout,
  getTripBlowout,
  listDayBlowoutDepartures,
} from "./blowouts";
import { blowoutSends, HOUR, ORIGIN } from "./blowouts.test-support";
import { createTrip } from "./trips";
import { changeTripCrew } from "./trips-crew";
import { listStaff } from "./trips-crew-reads";

const fileCtx = fileScopedShopContext();

beforeEach(() => {
  vi.stubEnv("APP_HOST", ORIGIN);
});

type Ctx = Awaited<ReturnType<typeof context>>;

async function context(
  divers: { fullName: string; email?: string }[] = [],
  { fresh = false }: { fresh?: boolean } = {},
) {
  const { db, shop } = fresh ? await seededShopContext() : fileCtx;
  const now = nowDate();
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Storm-Test Two-Tank",
    startsAt: new Date(now.getTime() + 20 * HOUR),
    endsAt: new Date(now.getTime() + 24 * HOUR),
    capacity: 12,
    plannedDives: 2,
  });
  if (!trip) throw new Error("test trip could not be created");
  const bookingIds: string[] = [];
  if (divers.length > 0) {
    const party = await createBookingParty(
      db,
      divers.map((diver) => ({
        actor: "staff" as const,
        shopId: shop.id,
        tripId: trip.id,
        fullName: diver.fullName,
        email: diver.email,
      })),
    );
    if (!party.ok) throw new Error(`test roster could not be booked: ${party.reason}`);
    bookingIds.push(...party.bookings.map((b) => b.bookingId));
  }
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Dana Reyes")))
    .limit(1);
  if (!owner) throw new Error("seeded owner missing");
  return { db, shop, trip, bookingIds, now, ownerId: owner.id };
}

function callInput(ctx: Ctx, provider: ReturnType<typeof fakeEmail>["provider"]) {
  return {
    shopId: ctx.shop.id,
    tripId: ctx.trip.id,
    calledByPersonId: ctx.ownerId,
    provider,
  };
}

describe("callDayBlowout — one weather call for several departures", () => {
  /** Another departure of the same morning, with its own booked diver. */
  async function sister(ctx: Ctx, title: string, hoursOut: number, diver?: string) {
    const trip = await createTrip(ctx.db, {
      shopId: ctx.shop.id,
      title,
      startsAt: new Date(ctx.now.getTime() + hoursOut * HOUR),
      endsAt: new Date(ctx.now.getTime() + (hoursOut + 2) * HOUR),
      capacity: 12,
      plannedDives: 2,
    });
    if (!trip) throw new Error("sister trip could not be created");
    if (diver) {
      const party = await createBookingParty(ctx.db, [
        {
          actor: "staff" as const,
          shopId: ctx.shop.id,
          tripId: trip.id,
          fullName: diver,
          email: `${diver.toLowerCase().replace(/\W+/g, ".")}@example.com`,
        },
      ]);
      if (!party.ok) throw new Error(`sister roster could not be booked: ${party.reason}`);
    }
    return trip;
  }

  it("cancels every departure called, and offers no diver a sister the same call cancels", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    const second = await sister(ctx, "Storm-Test Second Boat", 21, "Ben Gale");
    // Left standing: the one boat of the morning the call does not touch.
    const spared = await sister(ctx, "Storm-Test Spared Boat", 21.5);
    const email = fakeEmail();

    const results = await callDayBlowout(ctx.db, {
      shopId: ctx.shop.id,
      tripIds: [ctx.trip.id, second.id],
      calledByPersonId: ctx.ownerId,
      provider: email.provider,
    });

    expect(results.map((row) => [row.tripId, row.outcome.ok])).toEqual([
      [ctx.trip.id, true],
      [second.id, true],
    ]);
    const statuses = await ctx.db
      .select({ id: tripsTable.id, status: tripsTable.status })
      .from(tripsTable)
      .where(inArray(tripsTable.id, [ctx.trip.id, second.id, spared.id]));
    expect(Object.fromEntries(statuses.map((row) => [row.id, row.status]))).toEqual({
      [ctx.trip.id]: "cancelled",
      [second.id]: "cancelled",
      [spared.id]: "scheduled",
    });

    const sends = blowoutSends(email.sent);
    expect(sends.map((send) => send.diverName).sort()).toEqual(["Ada Storm", "Ben Gale"]);
    const offered = sends.flatMap((send) => send.alternatives.map((alt) => alt.bookingUrl));
    // The spared boat is still a plan, and the soonest one: it is offered…
    expect(offered.some((url) => url.endsWith(`/trips/${spared.id}`))).toBe(true);
    // …and neither boat this call cancels is offered to anybody.
    expect(offered.some((url) => url.includes(ctx.trip.id))).toBe(false);
    expect(offered.some((url) => url.includes(second.id))).toBe(false);

    // Each departure has its own ordinary cascade record.
    expect((await getTripBlowout(ctx.db, ctx.shop.id, ctx.trip.id))?.divers).toHaveLength(1);
    expect((await getTripBlowout(ctx.db, ctx.shop.id, second.id))?.divers).toHaveLength(1);
  });

  it("answers for a departure that has left and still calls the rest", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    const gone = await sister(ctx, "Storm-Test Gone Boat", -3);
    const email = fakeEmail();
    const results = await callDayBlowout(ctx.db, {
      shopId: ctx.shop.id,
      tripIds: [gone.id, ctx.trip.id, ctx.trip.id],
      calledByPersonId: ctx.ownerId,
      provider: email.provider,
    });
    expect(results).toEqual([
      { tripId: gone.id, outcome: { ok: false, reason: "trip_departed" } },
      { tripId: ctx.trip.id, outcome: expect.objectContaining({ ok: true, sent: 1 }) },
    ]);
  });

  it("refuses a departure twenty minutes past its start, and leaves it scheduled", async () => {
    const ctx = await context();
    const late = await sister(ctx, "Storm-Test Late Boat", -20 / 60, "Cal Squall");
    const results = await callDayBlowout(ctx.db, {
      shopId: ctx.shop.id,
      tripIds: [late.id, ctx.trip.id],
      calledByPersonId: ctx.ownerId,
      provider: fakeEmail().provider,
    });
    expect(results[0]).toEqual({
      tripId: late.id,
      outcome: { ok: false, reason: "trip_departed" },
    });
    expect(results[1]?.outcome.ok).toBe(true);
    const [row] = await ctx.db
      .select({ status: tripsTable.status })
      .from(tripsTable)
      .where(eq(tripsTable.id, late.id));
    expect(row?.status).toBe("scheduled");
    // The single-trip call holds the same line.
    expect(
      await callTripBlowout(ctx.db, { ...callInput(ctx, fakeEmail().provider), tripId: late.id }),
    ).toEqual({ ok: false, reason: "trip_departed" });
  });

  it("refuses a departure whose roll call has begun, hours before it is due out", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    // Any roll-call event counts: the crew are at the boat, counting heads.
    const boarded = await recordRollCall(ctx.db, {
      shopId: ctx.shop.id,
      tripId: ctx.trip.id,
      bookingId: ctx.bookingIds[0] as string,
      recordedByPersonId: ctx.ownerId,
      status: "not_boarded",
    });
    expect(boarded.ok).toBe(true);
    const [result] = await callDayBlowout(ctx.db, {
      shopId: ctx.shop.id,
      tripIds: [ctx.trip.id],
      calledByPersonId: ctx.ownerId,
      provider: fakeEmail().provider,
    });
    expect(result?.outcome).toEqual({ ok: false, reason: "trip_departed" });
  });

  it("still finishes every departure it set up when another one's setup throws", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    const second = await sister(ctx, "Storm-Test Throwing Boat", 21, "Ben Gale");
    const third = await sister(ctx, "Storm-Test Third Boat", 22, "Cal Squall");
    // The second departure's setup transaction fails outright (a dropped
    // connection, a deadlock); nothing about the first or third may be stranded.
    let transactions = 0;
    const faulty = new Proxy(ctx.db, {
      get(target, prop) {
        if (prop === "transaction") {
          return (...args: Parameters<typeof target.transaction>) => {
            transactions += 1;
            if (transactions === 2) throw new Error("injected setup failure");
            return target.transaction(...args);
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const email = fakeEmail();
    const results = await callDayBlowout(faulty, {
      shopId: ctx.shop.id,
      tripIds: [ctx.trip.id, second.id, third.id],
      calledByPersonId: ctx.ownerId,
      provider: email.provider,
    });
    expect(results.map((row) => [row.tripId, row.outcome.ok])).toEqual([
      [ctx.trip.id, true],
      [second.id, false],
      [third.id, true],
    ]);
    expect(results[1]?.outcome).toEqual({ ok: false, reason: "failed" });
    // Both called departures sent their divers' messages; the failed one was
    // never cancelled, so nobody on it is stranded without one.
    expect(
      blowoutSends(email.sent)
        .map((send) => send.diverName)
        .sort(),
    ).toEqual(["Ada Storm", "Cal Squall"]);
    const [left] = await ctx.db
      .select({ status: tripsTable.status })
      .from(tripsTable)
      .where(eq(tripsTable.id, second.id));
    expect(left?.status).toBe("scheduled");
  });

  it("tells the crew of every departure it calls off, at once", async () => {
    const ctx = await context();
    // Far past the seeded schedule, so no seeded crew clash refuses the assignment.
    const far = await sister(ctx, "Storm-Test Crewed Boat", 24 * 400);
    const staff = await listStaff(ctx.db, ctx.shop.id);
    const crew = staff.find(
      (row) => row.person.id !== ctx.ownerId && row.roles.includes("divemaster"),
    )?.person;
    if (!crew) throw new Error("seeded divemaster missing");
    expect(
      await changeTripCrew(
        ctx.db,
        ctx.shop.id,
        far.id,
        { operation: "assign", personId: crew.id },
        { actorPersonId: ctx.ownerId },
      ),
    ).toBe(true);
    await callDayBlowout(ctx.db, {
      shopId: ctx.shop.id,
      tripIds: [far.id],
      calledByPersonId: ctx.ownerId,
      provider: fakeEmail().provider,
    });
    const rows = await ctx.db
      .select({ change: crewNotices.change, settledAt: crewNotices.settledAt })
      .from(crewNotices)
      .where(and(eq(crewNotices.tripId, far.id), eq(crewNotices.personId, crew.id)));
    const calledOff = rows.filter((row) => row.change === "called_off");
    expect(calledOff).toHaveLength(1);
    // Settled straight away — not left for the hourly pass.
    expect(calledOff[0]?.settledAt).not.toBeNull();
  });

  it("is the single-trip call, so calling a departure again resumes and re-sends nobody", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    const email = fakeEmail();
    await callTripBlowout(ctx.db, callInput(ctx, email.provider));
    const [again] = await callDayBlowout(ctx.db, {
      shopId: ctx.shop.id,
      tripIds: [ctx.trip.id],
      calledByPersonId: ctx.ownerId,
      provider: email.provider,
    });
    expect(again?.outcome).toMatchObject({ ok: true, resumed: true, sent: 0 });
    expect(blowoutSends(email.sent)).toHaveLength(1);
  });

  it("refuses another shop's departure inside the same call", async () => {
    const ctx = await context();
    const [result] = await callDayBlowout(ctx.db, {
      shopId: ctx.shop.id,
      tripIds: ["00000000-0000-4000-8000-000000000999"],
      calledByPersonId: ctx.ownerId,
      provider: fakeEmail().provider,
    });
    expect(result?.outcome).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("listDayBlowoutDepartures", () => {
  it("lists a day's departures in order, with who is booked and which were already called", async () => {
    const ctx = await context([
      { fullName: "Ada Storm", email: "ada.storm@example.com" },
      { fullName: "Ben Gale", email: "ben.gale@example.com" },
    ]);
    await callTripBlowout(ctx.db, callInput(ctx, fakeEmail().provider));
    const from = new Date(ctx.trip.startsAt.getTime() - HOUR);
    const to = new Date(ctx.trip.startsAt.getTime() + HOUR);
    const rows = await listDayBlowoutDepartures(ctx.db, ctx.shop.id, { from, to });
    const mine = rows.find((row) => row.id === ctx.trip.id);
    expect(mine).toMatchObject({ booked: 2, calledOff: true, status: "cancelled" });
    expect(mine?.rollCallStarted).toBe(false);
    // Every message settled, so there is nothing to resume.
    expect(mine?.unsent).toBe(0);
    expect(rows.every((row) => row.startsAt >= from && row.startsAt < to)).toBe(true);
  });

  it("says who is crewing each departure, and whether roll call has begun", async () => {
    const ctx = await context([{ fullName: "Ada Storm", email: "ada.storm@example.com" }]);
    const staff = await listStaff(ctx.db, ctx.shop.id);
    const crew = staff.find((row) => row.person.id !== ctx.ownerId)?.person;
    if (!crew) throw new Error("seeded crew missing");
    // Far past the seeded schedule, so no seeded crew clash refuses the assignment.
    const far = await createTrip(ctx.db, {
      shopId: ctx.shop.id,
      title: "Storm-Test Crewed Boat",
      startsAt: new Date(ctx.now.getTime() + 24 * 400 * HOUR),
      endsAt: new Date(ctx.now.getTime() + (24 * 400 + 2) * HOUR),
      capacity: 12,
    });
    if (!far) throw new Error("far trip could not be created");
    expect(
      await changeTripCrew(ctx.db, ctx.shop.id, far.id, { operation: "assign", personId: crew.id }),
    ).toBe(true);
    await recordRollCall(ctx.db, {
      shopId: ctx.shop.id,
      tripId: ctx.trip.id,
      bookingId: ctx.bookingIds[0] as string,
      recordedByPersonId: ctx.ownerId,
      status: "not_boarded",
    });
    const around = async (startsAt: Date) =>
      listDayBlowoutDepartures(ctx.db, ctx.shop.id, {
        from: new Date(startsAt.getTime() - HOUR),
        to: new Date(startsAt.getTime() + HOUR),
      });
    const crewed = (await around(far.startsAt)).find((row) => row.id === far.id);
    expect(crewed?.crew).toEqual([crew.fullName]);
    expect(crewed?.rollCallStarted).toBe(false);
    const counted = (await around(ctx.trip.startsAt)).find((row) => row.id === ctx.trip.id);
    expect(counted?.rollCallStarted).toBe(true);
  });
});
