import { eq, inArray, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  cancelBooking,
  createBooking,
  createBookingParty,
  moveBooking,
  restoreBooking,
  selfCancelBooking,
  splitBookingIdentity,
} from "@/db/bookings/bookings";
import { ensureDemoSailsToday } from "@/db/demo/demo-refresh";
import { clearFinishedRehearsals } from "@/db/demo/rehearsals";
import { mergeDiverRecords } from "@/db/people/diver-merge";
import { getDiverMergePreview } from "@/db/people/diver-merge-preview";
import { boats, bookings, tripRequirements, tripsWithDeleted } from "@/db/schema";
import { basePatch } from "@/db/trips/trip-revision.test-support";
import {
  cancelDeparturesBelowMinimum,
  createTrip,
  editTrip,
  moveTrip,
  reinstateTrip,
  setTripStatus,
} from "@/db/trips/trips";
import { markBookingNoShow, undoBookingNoShow } from "@/features/boarding/no-show";
import { turnBookingAway } from "@/features/boarding/turn-away";
import { claimPartySeat, issuePartySeatClaims } from "@/features/bookings/seat-claims/store";
import { repointHeldBooking } from "@/features/people/identity-repoint";
import { anonymizeDiver } from "@/features/records/anonymize";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();
const HOUR = 3_600_000;
const inHours = (hours: number) => new Date(nowMs() + hours * HOUR);

let ownerId = "";
beforeEach(async () => {
  ownerId = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
});

async function departure(over: Parameters<typeof insertTrip>[2] = {}) {
  const trip = await insertTrip(ctx.db, ctx.shop.id, { startsAt: inHours(100), ...over });
  await ctx.db
    .insert(tripRequirements)
    .values({ tripId: trip.id, shopId: ctx.shop.id, requiresWaiver: true })
    .onConflictDoNothing();
  return trip;
}

type Booked = typeof bookings.$inferSelect;
async function seat(over: Partial<Booked> = {}, trip: Parameters<typeof insertTrip>[2] = {}) {
  const tripId = over.tripId ?? (await departure(trip)).id;
  const personId =
    over.personId ?? (await insertPerson(ctx.db, ctx.shop.id, { fullName: "Alex Kim" })).id;
  return insertBooking(ctx.db, { shopId: ctx.shop.id, tripId, personId }, over);
}

const seatNow = async (id: string) => {
  const [row] = await ctx.db.select().from(bookings).where(eq(bookings.id, id));
  if (!row) throw new Error("seat missing");
  return row;
};
const seatNumber = async (id: string) => (await seatNow(id)).offlineAssignmentGeneration;
const meetingNumber = async (id: string) => {
  const [row] = await ctx.db.select().from(tripsWithDeleted).where(eq(tripsWithDeleted.id, id));
  if (!row) throw new Error("departure missing");
  return row.offlineMeetingGeneration;
};

/** What a write did to the number, once the write itself is known to have happened. */
async function told(read: () => Promise<number>, write: () => Promise<unknown>) {
  const before = await read();
  expect(await write()).toBeTruthy();
  return (await read()) === before ? "kept" : "advanced";
}
const restored = async (id: string) =>
  (await restoreBooking(ctx.db, ctx.shop.id, id)) === "restored";
const ok = async (outcome: Promise<{ ok: boolean }>) => {
  expect(await outcome).toMatchObject({ ok: true });
  return true;
};

describe("a write that changes who holds a seat advances its number", () => {
  const cases: Record<string, () => Promise<{ id: string; write: () => Promise<unknown> }>> = {
    "staff cancel": async () => {
      const { id } = await seat();
      return { id, write: () => ok(cancelBooking(ctx.db, ctx.shop.id, id)) };
    },
    restore: async () => {
      const { id } = await seat({ status: "cancelled" });
      return { id, write: () => restored(id) };
    },
    move: async () => {
      const { id, tripId } = await seat();
      const target = await departure({ startsAt: inHours(130) });
      const input = { shopId: ctx.shop.id, bookingId: id, fromTripId: tripId };
      return { id, write: () => ok(moveBooking(ctx.db, { ...input, toTripId: target.id })) };
    },
    "booking a cancelled seat again": async () => {
      const { id: tripId } = await departure();
      const input = {
        actor: "staff" as const,
        shopId: ctx.shop.id,
        tripId,
        fullName: "Mae Current",
        email: "mae-current@example.com",
      };
      const first = await createBooking(ctx.db, input);
      if (!first.ok) throw new Error(first.reason);
      await cancelBooking(ctx.db, ctx.shop.id, first.bookingId);
      return { id: first.bookingId, write: () => ok(createBooking(ctx.db, input)) };
    },
    "no-show": async () => {
      const { id } = await seat({}, { startsAt: inHours(-0.2) });
      const input = { shopId: ctx.shop.id, bookingId: id, recordedByPersonId: ownerId };
      return { id, write: () => ok(markBookingNoShow(ctx.db, input)) };
    },
    "a no-show the dock saw": async () => {
      const { id, tripId } = await seat({ status: "no_show" }, { startsAt: inHours(-0.2) });
      const input = { shopId: ctx.shop.id, tripId, bookingId: id, recordedByPersonId: ownerId };
      return { id, write: () => ok(undoBookingNoShow(ctx.db, input)) };
    },
    "turned away": async () => {
      const { id } = await seat({}, { startsAt: inHours(0.5) });
      const input = { shopId: ctx.shop.id, bookingId: id, recordedByPersonId: ownerId };
      return { id, write: () => ok(turnBookingAway(ctx.db, { ...input, reason: "waiver" })) };
    },
    "identity split": async () => {
      const { id } = await seat({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Alex Kim" });
      const input = { shopId: ctx.shop.id, bookingId: id, actorPersonId: ownerId };
      const person = { fullName: "Alex Kim", dateOfBirth: "1990-04-02" };
      return { id, write: () => ok(splitBookingIdentity(ctx.db, { ...input, ...person })) };
    },
    "held seat handed to its namesake": async () => {
      const { id } = await seat({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Alex Kim" });
      const { id: toPersonId } = await insertPerson(ctx.db, ctx.shop.id, { fullName: "Alex Kim" });
      const input = { shopId: ctx.shop.id, bookingId: id, actorPersonId: ownerId, toPersonId };
      return { id, write: () => ok(repointHeldBooking(ctx.db, input)) };
    },
    "claimed party seat": async () => {
      const { lead, member } = await party();
      const claims = await issuePartySeatClaims(ctx.db, {
        shopId: ctx.shop.id,
        leadBookingId: lead,
      });
      const token = claims.find((entry) => entry.bookingId === member)?.claim?.token ?? "";
      const claimant = { token, fullName: "Milo Actual", email: "milo@example.com" };
      return { id: member, write: () => ok(claimPartySeat(ctx.db, { ...claimant, phone: "" })) };
    },
    "diver merge": async () => {
      const { id, personId } = await seat();
      const { id: survivorId } = await insertPerson(ctx.db, ctx.shop.id, { fullName: "Alex Kim" });
      return { id, write: () => merge(personId, survivorId) };
    },
  };
  cases["finished rehearsal"] = async () => {
    const over = 24 * 40;
    const { id } = await seat(
      {},
      { isRehearsal: true, isPrivate: true, startsAt: inHours(-over), endsAt: inHours(4 - over) },
    );
    return { id, write: () => clearFinishedRehearsals(ctx.db) };
  };
  for (const [name, arrange] of Object.entries(cases))
    it(name, async () => {
      const { id, write } = await arrange();
      expect(await told(() => seatNumber(id), write)).toBe("advanced");
    });
});

describe("a write that changes the meeting advances its number", () => {
  const start = inHours(100);
  const end = inHours(104);
  const made = async (over = {}) => {
    const trip = await createTrip(ctx.db, {
      shopId: ctx.shop.id,
      title: "Generation departure",
      startsAt: start,
      endsAt: end,
      capacity: 8,
      plannedDives: 2,
      ...over,
    });
    if (!trip) throw new Error("departure not created");
    return trip;
  };
  type Made = Awaited<ReturnType<typeof made>>;
  const edit = (change: object) => (trip: Made) =>
    ok(editTrip(ctx.db, ctx.shop.id, trip.id, { ...basePatch(trip), ...change }));
  const callOff = ({ id: tripId }: Made) =>
    setTripStatus(ctx.db, { shopId: ctx.shop.id, tripId, status: "cancelled" });

  const cases: Record<string, (trip: Made) => Promise<unknown>> = {
    "edited start": edit({ startsAt: inHours(99) }),
    "edited end": edit({ endsAt: inHours(105) }),
    "edited meeting days": edit({
      scheduleDays: [
        { startsAt: start, endsAt: inHours(102) },
        { startsAt: inHours(103), endsAt: end },
      ],
    }),
    "swapped boat": async (trip) => {
      const [boat] = await ctx.db
        .insert(boats)
        .values({ shopId: ctx.shop.id, name: "Spare hull", capacity: 12 })
        .returning();
      return edit({ boatId: boat?.id })(trip);
    },
    "moved on the board": (trip) => ok(moveTrip(ctx.db, ctx.shop.id, trip.id, inHours(125))),
    "called off": callOff,
  };
  for (const [name, write] of Object.entries(cases))
    it(name, async () => {
      const trip = await made();
      expect(
        await told(
          () => meetingNumber(trip.id),
          () => write(trip),
        ),
      ).toBe("advanced");
    });

  it("reinstated", async () => {
    const trip = await made();
    await callOff(trip);
    expect(
      await told(
        () => meetingNumber(trip.id),
        () =>
          ok(reinstateTrip(ctx.db, { shopId: ctx.shop.id, tripId: trip.id, actorPersonId: null })),
      ),
    ).toBe("advanced");
  });

  it("called off below its minimum", async () => {
    const { id } = await made({ minimumBookings: 6, minimumDecisionHours: 200 });
    const swept = () => cancelDeparturesBelowMinimum(ctx.db);
    expect(await told(() => meetingNumber(id), swept)).toBe("advanced");
    const [trip] = await ctx.db.select().from(tripsWithDeleted).where(eq(tripsWithDeleted.id, id));
    expect(trip?.status).toBe("cancelled");
  });

  it("the demo's boat pulled onto today", async () => {
    await ctx.db
      .update(tripsWithDeleted)
      .set({ status: "cancelled", cancelledAt: nowDate() })
      .where(eq(tripsWithDeleted.shopId, ctx.shop.id));
    const { id } = await made();
    expect(
      await told(
        () => meetingNumber(id),
        async () =>
          (await ensureDemoSailsToday(ctx.db, ctx.shop.id, ctx.shop.timezone)) === "moved",
      ),
    ).toBe("advanced");
  });
});

describe("a diver's own cancel advances the number", () => {
  it("for their seat and the unclaimed seats that go with it", async () => {
    const { lead, member } = await party();
    const before = [await seatNumber(lead), await seatNumber(member)];
    const input = { shopId: ctx.shop.id, bookingId: lead, withUnclaimedParty: true };
    await ok(selfCancelBooking(ctx.db, input));
    expect([(await seatNow(lead)).status, (await seatNow(member)).status]).toEqual([
      "cancelled",
      "cancelled",
    ]);
    expect(await seatNumber(lead)).not.toBe(before[0]);
    expect(await seatNumber(member)).not.toBe(before[1]);
  });
});

describe("a write that changes neither keeps the number", () => {
  it("a new row starts at zero", async () => {
    const { id, tripId } = await seat({ status: "cancelled" });
    expect([await seatNumber(id), await meetingNumber(tripId)]).toEqual([0, 0]);
  });

  it("an erasure", async () => {
    const { id, personId } = await seat({ dietaryNote: "no shellfish", status: "cancelled" });
    const input = { shopId: ctx.shop.id, personId, actorPersonId: ownerId };
    expect(
      await told(
        () => seatNumber(id),
        () => ok(anonymizeDiver(ctx.db, input)),
      ),
    ).toBe("kept");
    expect((await seatNow(id)).dietaryNote).toBeNull();
  });

  it("a second cancel", async () => {
    const { id } = await seat();
    const cancel = () => ok(cancelBooking(ctx.db, ctx.shop.id, id));
    await cancel();
    expect(await told(() => seatNumber(id), cancel)).toBe("kept");
  });

  it("a second call-off", async () => {
    const { id: tripId } = await departure();
    const callOff = () =>
      setTripStatus(ctx.db, { shopId: ctx.shop.id, tripId, status: "cancelled" });
    await callOff();
    expect(await told(() => meetingNumber(tripId), callOff)).toBe("kept");
  });

  it("an edit that moves nothing", async () => {
    const trip = await departure();
    const patch = {
      ...basePatch(trip),
      title: "Renamed",
      capacity: 9,
      meetingPointLabel: "Slip 4",
    };
    const edit = () => ok(editTrip(ctx.db, ctx.shop.id, trip.id, patch));
    expect(await told(() => meetingNumber(trip.id), edit)).toBe("kept");
  });

  it("a statement that writes the same person, departure and state back", async () => {
    const { id, personId, tripId } = await seat();
    const same = { personId, tripId, status: "booked" as const, wantsNitrox: true };
    await ctx.db.update(bookings).set(same).where(eq(bookings.id, id));
    expect(await seatNumber(id)).toBe(0);
  });
});

describe("whatever the statement", () => {
  it("raw SQL over many seats gives each its own number and hands it back", async () => {
    const seats = [await seat(), await seat(), await seat({ status: "cancelled" })];
    const ids = seats.map((row) => row.id);
    const { rows } = await ctx.db.execute<{ id: string; generation: number }>(
      sql`update bookings set status = 'cancelled' where ${inArray(bookings.id, ids)} returning id, offline_assignment_generation as generation`,
    );
    for (const row of rows) expect(await seatNumber(row.id)).toBe(row.generation);
    const [first, second, already] = await Promise.all(ids.map(seatNumber));
    expect(already).toBe(0);
    expect(new Set([0, first, second]).size).toBe(3);
  });

  it("an upsert that lands on a standing seat advances it", async () => {
    const { id, tripId, personId } = await seat();
    await ctx.db.execute(
      sql`insert into bookings (shop_id, trip_id, person_id, booked_as) values (${ctx.shop.id}, ${tripId}, ${personId}, 'diver')
        on conflict (trip_id, person_id) do update set status = 'cancelled'`,
    );
    expect((await seatNow(id)).status).toBe("cancelled");
    expect(await seatNumber(id)).not.toBe(0);
  });

  it("an update that returns its row returns the new number", async () => {
    const { id } = await seat();
    const [written] = await ctx.db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(eq(bookings.id, id))
      .returning();
    expect(written?.offlineAssignmentGeneration).not.toBe(0);
    expect(written).toEqual(await seatNow(id));
  });

  it("a number named beside a changed seat or meeting is drawn over", async () => {
    const { id, tripId } = await seat();
    await ctx.db
      .update(bookings)
      .set({ status: "cancelled", offlineAssignmentGeneration: 0 })
      .where(eq(bookings.id, id));
    await ctx.db
      .update(tripsWithDeleted)
      .set({ startsAt: inHours(99), offlineMeetingGeneration: 0 })
      .where(eq(tripsWithDeleted.id, tripId));
    expect([await seatNumber(id), await meetingNumber(tripId)]).not.toContain(0);
  });
});

async function party() {
  const { id: tripId } = await departure();
  const booked = { actor: "public" as const, shopId: ctx.shop.id, tripId };
  const outcome = await createBookingParty(ctx.db, [
    { ...booked, fullName: "Orla Organizer", email: "orla@example.com" },
    { ...booked, fullName: "Milo Member" },
  ]);
  const [lead, member] = outcome.ok ? outcome.bookings : [];
  if (!lead || !member) throw new Error("party not booked");
  return { lead: lead.bookingId, member: member.bookingId };
}

async function merge(personId: string, survivorId: string) {
  const ids = { shopId: ctx.shop.id, personId, survivorId };
  const preview = await getDiverMergePreview(ctx.db, ids);
  return ok(
    mergeDiverRecords({
      ...ids,
      db: ctx.db,
      actorPersonId: ownerId,
      acknowledged: preview?.acknowledgement || undefined,
    }),
  );
}
