import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { crewSubject } from "@/db/boarding/roll-call-subject";
import { createBookingParty } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { listNotificationDeliveryIssues } from "@/db/messages/notification-deliveries";
import { recordNotificationDelivery } from "@/db/messages/notifications";
import {
  bookings,
  executedDives,
  incidentReports,
  peopleWithRemoved,
  personRoles,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { createTrip } from "@/db/trips/trips";
import { HOUR_MS } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  clearFinishedRehearsals,
  isRehearsalTrip,
  REHEARSAL_HELD_DELIVERY,
  rehearsalsWithEvidence,
  shopRehearsalIds,
} from "./rehearsals";

/**
 * The module's own contract, one function at a time. The ADR's whole list of
 * places that honour a rehearsal is walked by `rehearsal-coverage.test.ts`;
 * this file pins the evidence rule the nightly delete trusts, and that every
 * read it makes stays inside one shop.
 */

const ctx = fileScopedShopContext();
const NOW = new Date("2031-05-10T12:00:00Z");
/** Far enough past any rehearsal here that only evidence can keep it. */
const late = (trip: { endsAt: Date }) => new Date(trip.endsAt.getTime() + 30 * 24 * HOUR_MS);

async function ownerOf(db: AppDb, shopId: string) {
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shopId), eq(personRoles.role, "owner")))
    .limit(1);
  if (!owner) throw new Error("seeded owner missing");
  return owner.id;
}

async function rehearsal(db: AppDb, shopId: string, isRehearsal = true) {
  const startsAt = new Date(NOW.getTime() + 48 * HOUR_MS);
  const trip = await createTrip(db, {
    shopId,
    title: "Training day drill",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 6,
    priceCents: isRehearsal ? 0 : 12_000,
    isRehearsal,
  });
  if (!trip) throw new Error("fixture failed");
  const party = await createBookingParty(db, [
    { actor: "staff" as const, shopId, tripId: trip.id, fullName: "Test Diver" },
  ]);
  if (!party.ok) throw new Error(`seat refused: ${party.reason}`);
  return { trip, bookingId: party.bookings[0].bookingId };
}

async function otherShop(db: AppDb) {
  const [other] = await db
    .insert(shops)
    .values({ name: "Other Reef", slug: "other-reef-rehearsals", timezone: "UTC" })
    .returning();
  if (!other) throw new Error("other shop insert failed");
  return other;
}

describe("rehearsalsWithEvidence", () => {
  it("counts a boarding, an after-dive count and a logged dive, and nothing clerical", async () => {
    const { db, shop } = ctx;
    const ownerId = await ownerOf(db, shop.id);
    const boarded = await rehearsal(db, shop.id);
    const counted = await rehearsal(db, shop.id);
    const logged = await rehearsal(db, shop.id);
    const dockside = await rehearsal(db, shop.id);
    const unlogged = await rehearsal(db, shop.id);
    const event = (
      seat: { trip: { id: string }; bookingId: string },
      status: "boarded" | "not_boarded",
      checkpoint: "departure" | "after_dive_1",
    ) => ({
      shopId: shop.id,
      tripId: seat.trip.id,
      bookingId: seat.bookingId,
      recordedByPersonId: ownerId,
      occurredAt: NOW,
      status,
      checkpoint,
    });
    await seedRollCallEvidence(db, [
      event(boarded, "boarded", "departure"),
      event(counted, "not_boarded", "after_dive_1"),
      event(dockside, "not_boarded", "departure"),
    ]);
    await db.insert(executedDives).values([
      { shopId: shop.id, tripId: logged.trip.id, diveNumber: 1 },
      { shopId: shop.id, tripId: unlogged.trip.id, diveNumber: 1, deletedAt: NOW },
    ]);
    const all = [boarded, counted, logged, dockside, unlogged].map((seat) => seat.trip.id);
    const kept = await rehearsalsWithEvidence(db, shop.id, all);
    expect([...kept].sort()).toEqual([boarded.trip.id, counted.trip.id, logged.trip.id].sort());
  });

  it("reads evidence only inside the shop it is asked about", async () => {
    // The event tables are append-only and their indexes lead with
    // `shop_id`; a row stamped with another shop is not this shop's evidence.
    const { db, shop } = ctx;
    const other = await otherShop(db);
    const ownerId = await ownerOf(db, shop.id);
    const { trip, bookingId } = await rehearsal(db, shop.id);
    await seedRollCallEvidence(db, {
      shopId: other.id,
      tripId: trip.id,
      bookingId,
      recordedByPersonId: ownerId,
      occurredAt: NOW,
      status: "boarded",
      checkpoint: "departure",
    });
    await db.insert(executedDives).values({ shopId: other.id, tripId: trip.id, diveNumber: 1 });
    expect((await rehearsalsWithEvidence(db, shop.id, [trip.id])).size).toBe(0);
    expect((await rehearsalsWithEvidence(db, other.id, [trip.id])).size).toBe(1);
  });

  it("answers an empty question without a query", async () => {
    expect((await rehearsalsWithEvidence(ctx.db, ctx.shop.id, [])).size).toBe(0);
  });
});

describe("clearFinishedRehearsals", () => {
  it("keeps a rehearsal with a boarded roll-call row and clears its evidence-free twin", async () => {
    const { db, shop } = ctx;
    const ownerId = await ownerOf(db, shop.id);
    const kept = await rehearsal(db, shop.id);
    const cleared = await rehearsal(db, shop.id);
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: kept.trip.id,
      bookingId: kept.bookingId,
      recordedByPersonId: ownerId,
      occurredAt: NOW,
      status: "boarded",
      checkpoint: "departure",
    });
    expect(await clearFinishedRehearsals(db, late(kept.trip))).toBe(1);
    const rows = await db
      .select({ id: tripsWithDeleted.id, deletedAt: tripsWithDeleted.deletedAt })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.shopId, shop.id));
    const byId = new Map(rows.map((row) => [row.id, row.deletedAt]));
    expect(byId.get(kept.trip.id)).toBeNull();
    expect(byId.get(cleared.trip.id)).not.toBeNull();
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, kept.bookingId));
    expect(seat?.status).not.toBe("cancelled");
  });

  it("keeps a rehearsal with a logged dive", async () => {
    const { db, shop } = ctx;
    const { trip } = await rehearsal(db, shop.id);
    await db.insert(executedDives).values({ shopId: shop.id, tripId: trip.id, diveNumber: 1 });
    expect(await clearFinishedRehearsals(db, late(trip))).toBe(0);
  });

  // The staff delete door (`countRollCallEvidence`) refuses on any crew row
  // too; the sweep must not quietly clear what that door would keep.
  it.each([
    ["a crew boarding at the dock", "boarded", "departure"],
    ["a crew member unaccounted for after a dive", "not_boarded", "after_dive_1"],
  ] as const)("keeps a rehearsal whose only evidence is %s", async (_label, status, checkpoint) => {
    const { db, shop } = ctx;
    const ownerId = await ownerOf(db, shop.id);
    const { trip } = await rehearsal(db, shop.id);
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: trip.id,
      ...crewSubject(ownerId),
      recordedByPersonId: ownerId,
      occurredAt: NOW,
      status,
      checkpoint,
    });
    expect(await clearFinishedRehearsals(db, late(trip))).toBe(0);
  });

  it("clears a rehearsal whose only crew row is a dockside not-boarded", async () => {
    const { db, shop } = ctx;
    const ownerId = await ownerOf(db, shop.id);
    const { trip } = await rehearsal(db, shop.id);
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: trip.id,
      ...crewSubject(ownerId),
      recordedByPersonId: ownerId,
      occurredAt: NOW,
      status: "not_boarded",
      checkpoint: "departure",
    });
    expect(await clearFinishedRehearsals(db, late(trip))).toBe(1);
  });

  it.each(["draft", "filed"] as const)(
    "keeps a rehearsal with an incident report, %s",
    async (status) => {
      // The Safety list joins a live trip; a swept rehearsal would hide its report.
      const { db, shop } = ctx;
      const ownerId = await ownerOf(db, shop.id);
      const { trip } = await rehearsal(db, shop.id);
      await db.insert(incidentReports).values(
        status === "draft"
          ? { shopId: shop.id, tripId: trip.id, createdByPersonId: ownerId }
          : {
              shopId: shop.id,
              tripId: trip.id,
              createdByPersonId: ownerId,
              status,
              filedAt: NOW,
              filedByPersonId: ownerId,
              occurredAt: NOW,
              whatHappened: "Drill casualty",
              firstAidGiven: false,
              oxygenGiven: false,
              emergencyServicesCalled: false,
              locationText: "Pool",
            },
      );
      expect(await clearFinishedRehearsals(db, late(trip))).toBe(0);
    },
  );

  it("reads crew rows and incident reports only inside the shop asked about", async () => {
    const { db, shop } = ctx;
    const other = await otherShop(db);
    const ownerId = await ownerOf(db, shop.id);
    const { trip } = await rehearsal(db, shop.id);
    await seedRollCallEvidence(db, {
      shopId: other.id,
      tripId: trip.id,
      ...crewSubject(ownerId),
      recordedByPersonId: ownerId,
      occurredAt: NOW,
      status: "boarded",
      checkpoint: "departure",
    });
    await db
      .insert(incidentReports)
      .values({ shopId: other.id, tripId: trip.id, createdByPersonId: ownerId });
    expect((await rehearsalsWithEvidence(db, shop.id, [trip.id])).size).toBe(0);
    expect((await rehearsalsWithEvidence(db, other.id, [trip.id])).size).toBe(1);
  });

  it("never touches a real departure", async () => {
    const { db, shop } = ctx;
    const { trip, bookingId } = await rehearsal(db, shop.id, false);
    await clearFinishedRehearsals(db, late(trip));
    const [live] = await db.select().from(tripsWithDeleted).where(eq(tripsWithDeleted.id, trip.id));
    expect(live?.deletedAt).toBeNull();
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    expect(seat?.status).not.toBe("cancelled");
  });
});

describe("isRehearsalTrip and shopRehearsalIds", () => {
  it("answer inside one shop, cleared rehearsals included", async () => {
    const { db, shop } = ctx;
    const other = await otherShop(db);
    const { trip, bookingId } = await rehearsal(db, shop.id);
    const real = await rehearsal(db, shop.id, false);
    expect(await isRehearsalTrip(db, shop.id, trip.id)).toBe(true);
    expect(await isRehearsalTrip(db, other.id, trip.id)).toBe(false);
    expect(await isRehearsalTrip(db, shop.id, real.trip.id)).toBe(false);
    expect(await isRehearsalTrip(db, shop.id, "not-a-uuid")).toBe(false);
    await clearFinishedRehearsals(db, late(trip));
    expect(await isRehearsalTrip(db, shop.id, trip.id)).toBe(true);
    const ids = await shopRehearsalIds(db, shop.id);
    expect(ids.tripIds.has(trip.id)).toBe(true);
    expect(ids.bookingIds.has(bookingId)).toBe(true);
    expect(ids.tripIds.has(real.trip.id)).toBe(false);
    expect((await shopRehearsalIds(db, other.id)).tripIds.size).toBe(0);
  });
});

/**
 * **A held send is not a failed one**. Every email about a rehearsal is
 * held at the chokepoint and recorded `failed / rehearsal_departure`; read as a
 * delivery issue, it put "confirmation failed" on Today for a message nobody
 * was ever meant to receive. A real failure on the same kind still shows.
 */
describe("a send held for a rehearsal", () => {
  it("is not a delivery issue staff are asked to chase", async () => {
    const { db, shop } = ctx;
    const held = await rehearsal(db, shop.id);
    const real = await rehearsal(db, shop.id, false);
    await recordNotificationDelivery(db, {
      shopId: shop.id,
      bookingId: held.bookingId,
      kind: "booking_confirmation",
      delivery: REHEARSAL_HELD_DELIVERY,
    });
    await recordNotificationDelivery(db, {
      shopId: shop.id,
      bookingId: real.bookingId,
      kind: "booking_confirmation",
      delivery: { status: "failed", retryable: false, errorCode: "provider_error" },
    });
    const issues = await listNotificationDeliveryIssues(db, shop.id);
    const bookingIds = issues.map((issue) => issue.booking.id);
    expect(bookingIds).toContain(real.bookingId);
    expect(bookingIds).not.toContain(held.bookingId);
  });
});
