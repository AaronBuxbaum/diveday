// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import {
  bookings,
  diveSites,
  peopleWithRemoved,
  personRoles,
  shops,
  tripDives,
  tripStageEvents,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema/index";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { createTrip } from "@/db/trips/trips";
import { diveSiteSlugFrom } from "@/lib/sites/dive-site-slug";
import { fileScopedShopContext } from "@/test/db";
import { latestTripStage, latestTripStagesByTrip, recordTripStage } from "./trip-stages";

const ctx = fileScopedShopContext();

/**
 * **A control on a safety surface** — ADR 20260904-reef-all-the-way-down,
 * Budget rule 4. The failure paths come first, because the writer's whole job
 * is to refuse a tap that should not be recorded, and because what this
 * publishes reaches an anonymous visitor.
 */
const ZONE = "America/New_York";
const NOW = new Date("2026-07-21T13:30:00.000Z");

async function freshShop(slug: string) {
  const db = ctx.db;
  const [shop] = await db
    .insert(shops)
    .values({ name: `Shop ${slug}`, slug, timezone: ZONE })
    .returning();
  if (!shop) throw new Error("test shop insert failed");
  return { db, shopId: shop.id };
}

async function aStaffer(db: AppDb, shopId: string, fullName = "Keiko Tanaka") {
  const [person] = await db.insert(peopleWithRemoved).values({ shopId, fullName }).returning();
  if (!person) throw new Error("test person insert failed");
  await db.insert(personRoles).values({ personId: person.id, role: "instructor" });
  // A role alone is not staff: `loadActiveStaffRoles` reads the account's
  // status, so a crew member with a disabled account is refused at the tap.
  await db.insert(userAccounts).values({
    personId: person.id,
    email: `${fullName.toLowerCase().replaceAll(" ", ".")}.${shopId.slice(0, 8)}@demo.invalid`,
    hashedPassword: "x",
  });
  return person.id;
}

async function aDiver(db: AppDb, shopId: string, fullName = "Ada Lindqvist") {
  const [person] = await db.insert(peopleWithRemoved).values({ shopId, fullName }).returning();
  if (!person) throw new Error("test person insert failed");
  return person.id;
}

async function aDeparture(
  db: AppDb,
  shopId: string,
  opts: { startsAt?: Date; isPrivate?: boolean; siteName?: string | null } = {},
) {
  const startsAt = opts.startsAt ?? new Date("2026-07-21T12:00:00.000Z");
  const trip = await createTrip(db, {
    shopId,
    title: "Two-Tank Reef",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
    capacity: 12,
    plannedDives: 2,
  });
  if (!trip) throw new Error("test trip insert failed");
  if (opts.isPrivate)
    await db
      .update(tripsWithDeleted)
      .set({ isPrivate: true })
      .where(eq(tripsWithDeleted.id, trip.id));
  if (opts.siteName !== null) {
    const [site] = await db
      .insert(diveSites)
      // Unique per departure: a shop may not name two sites the same.
      .values(
        ((name) => ({ shopId, name, slug: diveSiteSlugFrom(name) }))(
          opts.siteName ?? `Molasses Reef ${trip.id.slice(0, 8)}`,
        ),
      )
      .returning();
    if (!site) throw new Error("test site insert failed");
    // `createTrip` already lays out one `trip_dives` row per planned dive, so
    // the plan is edited rather than added to.
    await db
      .update(tripDives)
      .set({ diveSiteId: site.id })
      .where(and(eq(tripDives.tripId, trip.id), eq(tripDives.diveNumber, 1)));
  }
  return trip;
}

describe("recordTripStage", () => {
  it("refuses a person who is not staff at this shop", async () => {
    const { db, shopId } = await freshShop("stage-not-staff");
    const trip = await aDeparture(db, shopId);
    const diver = await aDiver(db, shopId);
    expect(
      await recordTripStage(db, {
        shopId,
        tripId: trip.id,
        stage: "underway",
        recordedByPersonId: diver,
      }),
    ).toEqual({ ok: false, reason: "staff_not_found" });
  });

  it("refuses another shop's departure", async () => {
    const { db, shopId } = await freshShop("stage-tenant");
    const [other] = await db
      .insert(shops)
      .values({ name: "Neighbour", slug: "stage-neighbour", timezone: ZONE })
      .returning();
    if (!other) throw new Error("neighbor insert failed");
    const theirs = await aDeparture(db, other.id);
    const staffer = await aStaffer(db, shopId);
    expect(
      await recordTripStage(db, {
        shopId,
        tripId: theirs.id,
        stage: "underway",
        recordedByPersonId: staffer,
      }),
    ).toEqual({ ok: false, reason: "trip_unavailable" });
  });

  it("refuses a departure the shop deleted", async () => {
    const { db, shopId } = await freshShop("stage-deleted");
    const trip = await aDeparture(db, shopId);
    const staffer = await aStaffer(db, shopId);
    await db
      .update(tripsWithDeleted)
      .set({ deletedAt: NOW })
      .where(eq(tripsWithDeleted.id, trip.id));
    expect(
      await recordTripStage(db, {
        shopId,
        tripId: trip.id,
        stage: "underway",
        recordedByPersonId: staffer,
      }),
    ).toEqual({ ok: false, reason: "trip_unavailable" });
  });

  it("stamps the site off the plan, and a later edit does not rewrite it", async () => {
    const { db, shopId } = await freshShop("stage-site-snapshot");
    const trip = await aDeparture(db, shopId, { siteName: "Molasses Reef" });
    const staffer = await aStaffer(db, shopId);
    await recordTripStage(db, {
      shopId,
      tripId: trip.id,
      stage: "underway",
      recordedByPersonId: staffer,
    });

    const [elsewhere] = await db
      .insert(diveSites)
      .values({ shopId, name: "French Reef", slug: "french-reef" })
      .returning();
    if (!elsewhere) throw new Error("second site insert failed");
    await db
      .update(tripDives)
      .set({ diveSiteId: elsewhere.id })
      .where(eq(tripDives.tripId, trip.id));

    expect(await latestTripStage(db, shopId, trip.id)).toMatchObject({
      stage: "underway",
      siteName: "Molasses Reef",
    });
  });

  it("has no site to stamp on a departure with no plan", async () => {
    const { db, shopId } = await freshShop("stage-no-site");
    const trip = await aDeparture(db, shopId, { siteName: null });
    const staffer = await aStaffer(db, shopId);
    await recordTripStage(db, {
      shopId,
      tripId: trip.id,
      stage: "underway",
      recordedByPersonId: staffer,
    });
    expect(await latestTripStage(db, shopId, trip.id)).toMatchObject({ siteName: null });
  });

  it("lets the crew take a word back by saying the next one", async () => {
    const { db, shopId } = await freshShop("stage-newest-wins");
    const trip = await aDeparture(db, shopId);
    const staffer = await aStaffer(db, shopId);
    await recordTripStage(db, {
      shopId,
      tripId: trip.id,
      stage: "underway",
      recordedByPersonId: staffer,
      recordedAt: new Date("2026-07-21T12:10:00.000Z"),
    });
    await recordTripStage(db, {
      shopId,
      tripId: trip.id,
      stage: "boarding",
      recordedByPersonId: staffer,
      recordedAt: new Date("2026-07-21T12:20:00.000Z"),
    });
    expect(await latestTripStage(db, shopId, trip.id)).toMatchObject({
      stage: "boarding",
      recordedByName: "Keiko Tanaka",
    });
  });
});

describe("latestTripStage", () => {
  it("resolves the crew name only from this shop's own people", async () => {
    // The `people` join carries its own `shop_id`, for the reason the `dive_sites`
    // join beside it does: the close-out reads this name back into the day's
    // record, and a mis-tenanted `recorded_by_person_id` must resolve to no name
    // at all rather than to another shop's staffer.
    const { db, shopId } = await freshShop("stage-crew-scope");
    const [otherShop] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "stage-crew-scope-other", timezone: ZONE })
      .returning({ id: shops.id });
    if (!otherShop) throw new Error("expected a second shop");
    const foreign = await aDiver(db, otherShop.id, "Another Shop's Deckhand");
    const trip = await aDeparture(db, shopId);
    const staffer = await aStaffer(db, shopId);
    await recordTripStage(db, {
      shopId,
      tripId: trip.id,
      stage: "underway",
      recordedByPersonId: staffer,
      recordedAt: new Date("2026-07-21T12:10:00.000Z"),
    });
    // Reach past the writer, which proves the staff role before it writes, to
    // the state a future writer or a bad migration could leave behind.
    await db
      .update(tripStageEvents)
      .set({ recordedByPersonId: foreign })
      .where(eq(tripStageEvents.shopId, shopId));

    const reading = await latestTripStage(db, shopId, trip.id);
    expect(reading?.stage).toBe("underway");
    expect(reading?.recordedByName).toBeNull();
  });
});

describe("latestTripStagesByTrip", () => {
  it("answers one stage per departure in a single pass", async () => {
    const { db, shopId } = await freshShop("stage-by-trip");
    const morning = await aDeparture(db, shopId, {
      startsAt: new Date("2026-07-21T11:00:00.000Z"),
    });
    const afternoon = await aDeparture(db, shopId, {
      startsAt: new Date("2026-07-21T17:00:00.000Z"),
    });
    const quiet = await aDeparture(db, shopId, { startsAt: new Date("2026-07-21T21:00:00.000Z") });
    const staffer = await aStaffer(db, shopId);
    await recordTripStage(db, {
      shopId,
      tripId: morning.id,
      stage: "home",
      recordedByPersonId: staffer,
    });
    await recordTripStage(db, {
      shopId,
      tripId: afternoon.id,
      stage: "underway",
      recordedByPersonId: staffer,
    });

    const byTrip = await latestTripStagesByTrip(db, shopId, [morning.id, afternoon.id, quiet.id]);
    expect(byTrip.get(morning.id)?.stage).toBe("home");
    expect(byTrip.get(afternoon.id)?.stage).toBe("underway");
    expect(byTrip.has(quiet.id)).toBe(false);
  });
});

/**
 * "Heading in" and "Home" while the last after-dive roll call
 * still has somebody unmarked. Recorded all the same — a stage is what the
 * crew said, never refused — and the writer reports the open count, so the
 * warning is the server's and not the screen's alone.
 */
describe("recordTripStage on the way home", () => {
  async function aBoardedDiver(db: AppDb, shopId: string, tripId: string, staffer: string) {
    const person = await aDiver(db, shopId, "Ana Ruiz");
    const [booking] = await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId, tripId, personId: person })
      .returning();
    if (!booking) throw new Error("test booking insert failed");
    await seedRollCallEvidence(db, {
      shopId,
      tripId,
      bookingId: booking.id,
      recordedByPersonId: staffer,
      status: "boarded",
      checkpoint: "departure",
      occurredAt: new Date("2026-07-21T12:00:00.000Z"),
    });
    return booking.id;
  }

  it("records the word and reports who the last roll call has not marked", async () => {
    const { db, shopId } = await freshShop("stage-homeward-open");
    const trip = await aDeparture(db, shopId);
    const staffer = await aStaffer(db, shopId);
    await aBoardedDiver(db, shopId, trip.id, staffer);
    const outcome = await recordTripStage(db, {
      shopId,
      tripId: trip.id,
      stage: "heading_in",
      recordedByPersonId: staffer,
      recordedAt: NOW,
    });
    expect(outcome).toMatchObject({
      ok: true,
      rollCallOpen: {
        kind: "unmarked",
        checkpoint: "after_dive_2",
        divers: 1,
        crew: 0,
        missing: 0,
      },
    });
    // Warned, never refused: the word stands.
    expect(await latestTripStage(db, shopId, trip.id)).toMatchObject({ stage: "heading_in" });
  });

  it("reports nothing once the last roll call has everyone, or for a word mid-trip", async () => {
    const { db, shopId } = await freshShop("stage-homeward-closed");
    const trip = await aDeparture(db, shopId);
    const staffer = await aStaffer(db, shopId);
    const bookingId = await aBoardedDiver(db, shopId, trip.id, staffer);
    expect(
      await recordTripStage(db, {
        shopId,
        tripId: trip.id,
        stage: "surface",
        recordedByPersonId: staffer,
        recordedAt: NOW,
      }),
    ).toMatchObject({ ok: true, rollCallOpen: null });

    await seedRollCallEvidence(db, {
      shopId,
      tripId: trip.id,
      bookingId,
      recordedByPersonId: staffer,
      status: "boarded",
      checkpoint: "after_dive_2",
      occurredAt: new Date("2026-07-21T15:00:00.000Z"),
    });
    // No crew is rostered, so the crew half has nobody to owe a statement about.
    expect(
      await recordTripStage(db, {
        shopId,
        tripId: trip.id,
        stage: "home",
        recordedByPersonId: staffer,
        recordedAt: NOW,
      }),
    ).toMatchObject({ ok: true, rollCallOpen: null });
  });

  it("counts a diver recorded not back aboard as open", async () => {
    const { db, shopId } = await freshShop("stage-homeward-missing");
    const trip = await aDeparture(db, shopId);
    const staffer = await aStaffer(db, shopId);
    const bookingId = await aBoardedDiver(db, shopId, trip.id, staffer);
    await seedRollCallEvidence(db, {
      shopId,
      tripId: trip.id,
      bookingId,
      recordedByPersonId: staffer,
      status: "not_boarded",
      checkpoint: "after_dive_2",
      occurredAt: new Date("2026-07-21T15:00:00.000Z"),
    });
    expect(
      await recordTripStage(db, {
        shopId,
        tripId: trip.id,
        stage: "home",
        recordedByPersonId: staffer,
        recordedAt: NOW,
      }),
    ).toMatchObject({
      ok: true,
      rollCallOpen: {
        kind: "unmarked",
        checkpoint: "after_dive_2",
        divers: 0,
        crew: 0,
        missing: 1,
      },
    });
  });
});
