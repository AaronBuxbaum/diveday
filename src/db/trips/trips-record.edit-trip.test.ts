import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { tripChangeEvents } from "@/db/schema";
import { listDiveSites } from "@/db/sites/dive-sites";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { listTripChangeEvents } from "./trip-change-events";
import { basePatch, revisionOf } from "./trip-revision.test-support";
import { createTrip, editTrip, editTripConditions } from "./trips";

const ctx = fileScopedShopContext();

/**
 * **What counts as a calendar revision**.
 *
 * `trips.revision` ships as RFC 5545 `SEQUENCE`, and both directions of
 * getting it wrong are silent. Under-bumping strands a diver at the dock at
 * the old time, because a client that sees an unchanged sequence may keep the
 * old `DTSTART`. Over-bumping re-alerts every phone on the boat for an edit
 * they cannot see. The two negative cases below are as load-bearing as the two
 * positive ones.
 */
describe("editTrip and the calendar revision", () => {
  async function departure() {
    const { db, shop } = ctx;
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Revision — a two-tank morning",
      startsAt: new Date("2030-09-05T12:00:00.000Z"),
      endsAt: new Date("2030-09-05T16:00:00.000Z"),
      capacity: 8,
      plannedDives: 2,
    });
    if (!trip) throw new Error("trip not created");
    return { db, shop, trip };
  }

  it("bumps when the departure time changes", async () => {
    const { db, shop, trip } = await departure();
    expect(trip.revision).toBe(0);

    await editTrip(db, shop.id, trip.id, {
      ...basePatch(trip),
      startsAt: new Date("2030-09-05T14:00:00.000Z"),
      endsAt: new Date("2030-09-05T18:00:00.000Z"),
    });

    expect(await revisionOf(db, shop.id, trip.id)).toBe(1);
  });

  it("bumps when a dive's site is swapped", async () => {
    const { db, shop, trip } = await departure();
    const sites = await listDiveSites(db, shop.id);
    const [first, second] = sites;
    if (!first || !second) throw new Error("seeded shop needs two dive sites");

    await editTrip(db, shop.id, trip.id, {
      ...basePatch(trip),
      dives: [{ diveSiteId: first.id }, { diveSiteId: second.id }],
    });
    const afterFirstPlan = await revisionOf(db, shop.id, trip.id);
    expect(afterFirstPlan).toBe(1);

    // Same two sites, other way round: a different day for the diver reading
    // the entry, so a different revision.
    await editTrip(db, shop.id, trip.id, {
      ...basePatch(trip),
      dives: [{ diveSiteId: second.id }, { diveSiteId: first.id }],
    });
    expect(await revisionOf(db, shop.id, trip.id)).toBe(2);

    // And re-saving the identical plan is not an edit at all.
    await editTrip(db, shop.id, trip.id, {
      ...basePatch(trip),
      dives: [{ diveSiteId: second.id }, { diveSiteId: first.id }],
    });
    expect(await revisionOf(db, shop.id, trip.id)).toBe(2);
  });

  it("does not bump for a title, description, price or capacity edit", async () => {
    const { db, shop, trip } = await departure();

    await editTrip(db, shop.id, trip.id, {
      ...basePatch(trip),
      title: "Revision — renamed on the board",
      description: "Bring a hood, the springs run cold",
      priceCents: 21_000,
      capacity: 10,
    });

    expect(await revisionOf(db, shop.id, trip.id)).toBe(0);
  });

  it("never bumps for a conditions note, however many the crew write", async () => {
    // The failure this exists to prevent: a phone that buzzes every time
    // somebody types the vis at the rail.
    const { db, shop, trip } = await departure();

    await editTripConditions(db, shop.id, trip.id, { conditionsSummary: "Light chop, vis 40ft" });
    await editTripConditions(db, shop.id, trip.id, { conditionsSummary: "Flat, vis 60ft" });
    await editTripConditions(db, shop.id, trip.id, { conditionsHold: true });

    expect(await revisionOf(db, shop.id, trip.id)).toBe(0);
  });
});

/**
 * **A site change on the diver's ledger**:
 * one edit that moves the day's sites writes one `site_change` entry, naming
 * who made it and when, in the same transaction as the dives; a save that
 * leaves the run as the diver reads it writes none.
 */
describe("editTrip and the site-change ledger", () => {
  async function departure() {
    const { db, shop } = ctx;
    const trip = await createTrip(db, {
      shopId: shop.id,
      title: "Ledger — a two-tank morning",
      startsAt: new Date("2030-09-06T12:00:00.000Z"),
      endsAt: new Date("2030-09-06T16:00:00.000Z"),
      capacity: 8,
      plannedDives: 2,
    });
    if (!trip) throw new Error("trip not created");
    const [first, second, third] = await listDiveSites(db, shop.id);
    if (!first || !second || !third) throw new Error("seeded shop needs three dive sites");
    const actor = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const patch = {
      title: trip.title,
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      capacity: trip.capacity,
      plannedDives: 2,
      changeActorPersonId: actor,
    };
    return { db, shop, trip, sites: [first, second, third] as const, actor, patch };
  }

  const siteEntries = (db: AppDb, tripId: string) =>
    db
      .select()
      .from(tripChangeEvents)
      .where(and(eq(tripChangeEvents.tripId, tripId), eq(tripChangeEvents.kind, "site_change")));

  it("writes one entry per site edit, naming who and when, with the run before and after", async () => {
    const { db, shop, trip, sites, actor, patch } = await departure();
    const [a, b, c] = sites;
    await editTrip(db, shop.id, trip.id, {
      ...patch,
      dives: [{ diveSiteId: a.id }, { diveSiteId: b.id }],
    });
    const planned = await siteEntries(db, trip.id);
    expect(planned).toHaveLength(1);

    // 06:40, the crew's call relayed by the office: the day moves to another site.
    const before = nowDate();
    await editTrip(db, shop.id, trip.id, {
      ...patch,
      dives: [{ diveSiteId: c.id }, { diveSiteId: c.id }],
    });
    const entries = await siteEntries(db, trip.id);
    expect(entries).toHaveLength(2);
    const moved = entries.find((entry) => entry.id !== planned[0]?.id);
    expect(moved).toMatchObject({
      shopId: shop.id,
      source: "shop",
      actorPersonId: actor,
      beforeValue: { siteNames: [a.name, b.name].join("\n") },
      afterValue: { siteNames: [c.name, c.name].join("\n") },
    });
    expect(moved?.occurredAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1_000);
    // The diver's ledger reads it.
    const ledger = await listTripChangeEvents(db, shop.id, trip.id);
    expect(ledger.filter((event) => event.kind === "site_change")).toHaveLength(2);
  });

  it("writes nothing for a save that leaves the run as the diver reads it", async () => {
    const { db, shop, trip, sites, patch } = await departure();
    const [a, b] = sites;
    const plan = { ...patch, dives: [{ diveSiteId: a.id }, { diveSiteId: b.id }] };
    await editTrip(db, shop.id, trip.id, plan);
    expect(await siteEntries(db, trip.id)).toHaveLength(1);

    // The identical plan again, a title and price edit, and a patch with no dives.
    await editTrip(db, shop.id, trip.id, plan);
    await editTrip(db, shop.id, trip.id, { ...plan, title: "Renamed", priceCents: 12_000 });
    await editTrip(db, shop.id, trip.id, { ...patch, title: "Renamed again" });
    expect(await siteEntries(db, trip.id)).toHaveLength(1);
  });

  it("writes an entry when the same sites swap order: a different day for the diver", async () => {
    const { db, shop, trip, sites, patch } = await departure();
    const [a, b] = sites;
    await editTrip(db, shop.id, trip.id, {
      ...patch,
      dives: [{ diveSiteId: a.id }, { diveSiteId: b.id }],
    });
    await editTrip(db, shop.id, trip.id, {
      ...patch,
      dives: [{ diveSiteId: b.id }, { diveSiteId: a.id }],
    });
    const entries = await siteEntries(db, trip.id);
    expect(entries.map((entry) => entry.afterValue.siteNames)).toEqual(
      expect.arrayContaining([[b.name, a.name].join("\n")]),
    );
    expect(entries).toHaveLength(2);
  });

  it("writes an entry when a repeated site moves or gains a dive (review of #3061)", async () => {
    const { db, shop, trip, sites, patch } = await departure();
    const [wreck, reef] = sites;
    await editTrip(db, shop.id, trip.id, {
      ...patch,
      plannedDives: 3,
      dives: [{ diveSiteId: wreck.id }, { diveSiteId: reef.id }, { diveSiteId: wreck.id }],
    });
    // The wreck's two dives put back to back for the tide.
    await editTrip(db, shop.id, trip.id, {
      ...patch,
      plannedDives: 3,
      dives: [{ diveSiteId: wreck.id }, { diveSiteId: wreck.id }, { diveSiteId: reef.id }],
    });
    // And a fourth tank at the reef.
    await editTrip(db, shop.id, trip.id, {
      ...patch,
      plannedDives: 4,
      dives: [
        { diveSiteId: wreck.id },
        { diveSiteId: wreck.id },
        { diveSiteId: reef.id },
        { diveSiteId: reef.id },
      ],
    });
    const runs = (await siteEntries(db, trip.id)).map((entry) => entry.afterValue.siteNames);
    expect(runs).toHaveLength(3);
    expect(runs).toEqual(
      expect.arrayContaining([
        [wreck.name, wreck.name, reef.name].join("\n"),
        [wreck.name, wreck.name, reef.name, reef.name].join("\n"),
      ]),
    );
  });
});
