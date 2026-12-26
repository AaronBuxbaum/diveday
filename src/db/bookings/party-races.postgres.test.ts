import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import {
  addPartySeat,
  cancelBooking,
  createBooking,
  createBookingParty,
  expireGroupHolds,
  moveBooking,
  moveParty,
  selfCancelBooking,
} from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { bookings, tripRequirements } from "@/db/schema";
import { claimPartySeat } from "@/features/bookings/seat-claims/store";
import { markPartyPaid, previewPartyPayment } from "@/features/money/payment-marks";
import { HOUR_MS, nowDate, nowMs } from "@/lib/time/clock";
import { interruptAtEveryStatement } from "@/test/interrupt-walk";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { raceShop } from "@/test/postgres-shop";
import { withRacingStatement } from "@/test/racing-statement";
import { insertBooking, insertPerson, insertStaff, insertTrip } from "@/test/rows";

type World = {
  shopId: string;
  staffId: string;
  reef: string;
  wreck: string;
  lead: string;
  member: string;
  token: string;
  owedCents: number;
};

const party =
  (hold: "none" | "due" | "open", places = 8) =>
  async (db: AppDb): Promise<World> => {
    const shop = await raceShop(db);
    const staff = await insertStaff(db, shop.id, ["owner"]);
    const boat = async (title: string) => {
      const startsAt = new Date(nowMs() + 48 * HOUR_MS);
      const endsAt = new Date(startsAt.getTime() + 4 * HOUR_MS);
      const trip = await insertTrip(db, shop.id, {
        title,
        startsAt,
        endsAt,
        capacity: places,
        priceCents: 10_000,
      });
      await db.insert(tripRequirements).values({
        shopId: shop.id,
        tripId: trip.id,
        requiresWaiver: false,
        requiresPayment: true,
      });
      return trip.id;
    };
    const reef = await boat("Reef");
    const wreck = await boat("Wreck");
    const [one, other] = [randomUUID(), randomUUID()];
    const [member, lead] = one < other ? [one, other] : [other, one];
    const until =
      hold === "none" ? null : new Date(nowMs() + (hold === "due" ? -60_000 : 12 * HOUR_MS));
    for (const [id, name] of [
      [lead, "lead"],
      [member, "member"],
    ] as const) {
      const person = await insertPerson(db, shop.id, {
        fullName: name,
        email: name === "lead" ? "lead@example.com" : null,
      });
      await insertBooking(
        db,
        { shopId: shop.id, tripId: reef, personId: person.id },
        {
          id,
          partyLeadBookingId: id === lead ? null : lead,
          groupHoldUntil: until,
          createdAt: new Date(nowMs() - (id === lead ? 2_000 : 1_000)),
        },
      );
    }
    const link =
      hold === "due"
        ? null
        : await issueBookingCapability(db, {
            shopId: shop.id,
            bookingId: member,
            purpose: "claim",
          });
    const preview = await previewPartyPayment(db, {
      shopId: shop.id,
      tripId: reef,
      leadBookingId: lead,
      amountCents: 2_000,
    });
    return {
      shopId: shop.id,
      staffId: staff.id,
      reef,
      wreck,
      lead,
      member,
      token: link?.token ?? "",
      owedCents: preview.kind === "split" ? preview.owedCents : 0,
    };
  };

type Door = (db: AppDb, world: World) => Promise<unknown>;

const leadCancels: Door = (db, world) =>
  selfCancelBooking(db, { shopId: world.shopId, bookingId: world.lead, withUnclaimedParty: true });
const sweep: Door = async (db) => ({ ok: (await expireGroupHolds(db, nowDate())) >= 0 });
const deskTakesMoney: Door = (db, world) =>
  markPartyPaid(db, {
    shopId: world.shopId,
    tripId: world.reef,
    leadBookingId: world.lead,
    amountCents: 2_000,
    method: "cash",
    currency: "usd",
    recordedByPersonId: world.staffId,
    expectedOwedCents: world.owedCents,
  });
const moveWholeParty: Door = (db, world) =>
  moveParty(db, {
    shopId: world.shopId,
    fromTripId: world.reef,
    toTripId: world.wreck,
    leadBookingId: world.lead,
  });
const addSeat: Door = (db, world) =>
  addPartySeat(db, { shopId: world.shopId, leadBookingId: world.lead, seatName: "friend" });
const claim: Door = (db, world) =>
  claimPartySeat(db, { token: world.token, fullName: "Cleo", email: "cleo@example.com" });
const removeMember: Door = (db, world) => cancelBooking(db, world.shopId, world.member);
const moveMember: Door = (db, world) =>
  moveBooking(db, {
    shopId: world.shopId,
    fromTripId: world.reef,
    toTripId: world.wreck,
    bookingId: world.member,
  });

async function partyStaysWhole(db: AppDb, world: World): Promise<string | null> {
  const seats = await db.select().from(bookings).where(eq(bookings.shopId, world.shopId));
  const lead = seats.find((seat) => seat.id === world.lead);
  for (const seat of seats) {
    if (seat.partyLeadBookingId !== world.lead || seat.status === "cancelled") continue;
    if (lead && lead.status !== "cancelled" && seat.tripId !== lead.tripId)
      return "a member was left on another departure from their lead";
  }
  return null;
}

async function claimedKept(
  db: AppDb,
  world: World,
  answers: { paused: unknown; meanwhile: unknown[] },
): Promise<string | null> {
  const claimed = JSON.stringify(answers).includes('"personName":"Cleo"');
  const [seat] = await db
    .select({ status: bookings.status, claimedAt: bookings.claimedAt })
    .from(bookings)
    .where(and(eq(bookings.shopId, world.shopId), eq(bookings.id, world.member)));
  const wins = [answers.paused, ...answers.meanwhile].filter((one) =>
    JSON.stringify(one).includes('"personName":"Cleo"'),
  );
  if (wins.length > 1) return "one seat was claimed twice";
  return claimed && seat?.claimedAt === null ? "a claim answered yes and was lost" : null;
}

const succeeded = (answer: unknown) =>
  typeof answer === "object" &&
  answer !== null &&
  (("ok" in answer && answer.ok === true) || ("kind" in answer && answer.kind === "split"));

const PLACES = 3;
const partyBooksTheWreck: Door = (db, world) =>
  createBookingParty(
    db,
    ["dee", "eli"].map((fullName) => ({
      actor: "staff" as const,
      shopId: world.shopId,
      tripId: world.wreck,
      fullName,
    })),
  );
const walkInTakesTheWreck: Door = (db, world) =>
  createBooking(db, { actor: "staff", shopId: world.shopId, tripId: world.wreck, fullName: "fay" });

async function neverOversold(db: AppDb, world: World): Promise<string | null> {
  const seats = await db.select().from(bookings).where(eq(bookings.shopId, world.shopId));
  for (const tripId of [world.reef, world.wreck]) {
    const held = seats.filter((seat) => seat.tripId === tripId && seat.status === "booked").length;
    if (held > PLACES) return `a boat of ${PLACES} holds ${held}`;
  }
  return partyStaysWhole(db, world);
}

async function walk(
  hold: "none" | "due" | "open",
  paused: Door,
  meanwhile: Record<string, Door>,
  check: Parameters<typeof interruptAtEveryStatement<World>>[1]["check"] = partyStaysWhole,
  places?: number,
) {
  const pg = await postgresTestDb();
  const broken: string[] = [];
  const landed = new Set<string>();
  let waited = 0;
  for (const [name, door] of Object.entries(meanwhile)) {
    const result = await interruptAtEveryStatement(pg, {
      makeWorld: party(hold, places),
      paused,
      meanwhile: [door],
      check: async (db, world, answers) => {
        if (succeeded(answers.paused)) landed.add("paused");
        if (succeeded(answers.meanwhile[0])) landed.add(name);
        return check(db, world, answers);
      },
    });
    broken.push(...result.broken.map((line) => `${name}, ${line}`));
    waited += result.waited;
  }
  expect(broken).toEqual([]);
  expect(waited).toBeGreaterThan(0);
  expect([...landed].sort()).toEqual(["paused", ...Object.keys(meanwhile)].sort());
}

describePostgres("party seats, each operation interrupted before every database statement", () => {
  it("a lead's cancel never deadlocks with the hold sweep", async () => {
    await walk("due", leadCancels, { "the hold sweep": sweep });
  });

  it("a lead's cancel never deadlocks with the desk taking the party's money", async () => {
    await walk("none", leadCancels, { "the desk's party payment": deskTakesMoney });
  });

  it("a party move never deadlocks with the desk taking the party's money", async () => {
    await walk("none", moveWholeParty, { "the desk's party payment": deskTakesMoney });
  });

  it("a party move keeps the party together through every other party door", async () => {
    await walk("none", moveWholeParty, {
      "the lead cancels": leadCancels,
      "a seat is added": addSeat,
      "the member is claimed": claim,
      "the member is removed": removeMember,
      "the member moves alone": moveMember,
    });
  });

  it("a claim never deadlocks with the desk taking the party's money", async () => {
    await walk("open", claim, { "the desk's party payment": deskTakesMoney });
  });

  it("a claimed seat's link and a desk removal never deadlock", async () => {
    await walk("open", claim, { "the member is removed": removeMember });
  });

  it("a claim is made once and survives what runs beside it", async () => {
    await walk(
      "open",
      claim,
      {
        "a second claim": claim,
        "the lead cancels": leadCancels,
        "the hold sweep": sweep,
      },
      claimedKept,
    );
  });

  it("a seat added from the trip link never deadlocks or oversells", async () => {
    await walk("open", addSeat, {
      "a second seat added": addSeat,
      "the lead cancels": leadCancels,
      "the hold sweep": sweep,
      "the desk's party payment": deskTakesMoney,
      "the party moves": moveWholeParty,
    });
  });

  it("a party move never oversells the boat it lands on", async () => {
    await walk(
      "none",
      moveWholeParty,
      { "a walk-in takes a place": walkInTakesTheWreck },
      neverOversold,
      PLACES,
    );
    const pg = await postgresTestDb();
    const full = await interruptAtEveryStatement(pg, {
      makeWorld: party("none", PLACES),
      paused: moveWholeParty,
      meanwhile: [partyBooksTheWreck],
      check: neverOversold,
    });
    expect(full.broken).toEqual([]);
    expect(full.waited).toBeGreaterThan(0);
  });

  it("adding a seat to a lead moved meanwhile does not deadlock with their removal", async () => {
    const pg = await postgresTestDb();
    const world = await party("none")(pg.db);
    await pg.db
      .update(bookings)
      .set({ partyLeadBookingId: null })
      .where(eq(bookings.id, world.member));
    const locks = /from "trips".*for no key update/;
    let removal: Promise<unknown> = Promise.resolve();
    const movedFirst = withRacingStatement(pg.connect(), locks, () =>
      moveBooking(pg.db, {
        shopId: world.shopId,
        fromTripId: world.reef,
        toTripId: world.wreck,
        bookingId: world.lead,
      }),
    );
    const removedBetween = withRacingStatement(
      movedFirst,
      locks,
      async () => {
        removal = cancelBooking(pg.connect(), world.shopId, world.lead);
        await waitForLockWaiters(pg.db, 1);
      },
      2,
    );
    await expect(
      addPartySeat(removedBetween, {
        shopId: world.shopId,
        leadBookingId: world.lead,
        seatName: "friend",
      }),
    ).resolves.toEqual({ ok: false, reason: "lead_unavailable" });
    await removal;
  });
});
