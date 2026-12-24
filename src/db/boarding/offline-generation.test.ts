import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  cancelBooking,
  createBooking,
  createBookingParty,
  moveBooking,
  restoreBooking,
  splitBookingIdentity,
} from "@/db/bookings/bookings";
import { ensureDemoSailsToday } from "@/db/demo/demo-refresh";
import { getDiverMergePreview, mergeDiverRecords } from "@/db/people/diver-merge";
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
        () => ok(reinstateTrip(ctx.db, ctx.shop.id, trip.id)),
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
