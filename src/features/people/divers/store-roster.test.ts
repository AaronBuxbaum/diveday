import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { recordRentalFit } from "@/db/gear/rental-fit";
import { cards, peopleWithRemoved, tripsWithDeleted } from "@/db/schema/index";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { rentalFitSizeText as fitSize } from "@/lib/gear/rental-fit-text";
import { displayStoredPhone } from "@/lib/people/forgiving-fields";
import { nowDate } from "@/lib/time/clock";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { insertTrip } from "@/test/rows";
import { listDiverSummaries } from "./roster";
import { createDiver, deleteDiver, listBookableDivers } from "./store";

const ctx = fileScopedShopContext();

describe("roster search and pagination", () => {
  it("searches server-side by name, email, or phone", async () => {
    const { db, shop } = ctx;

    const byName = await listDiverSummaries(db, shop.id, { query: "priya" });
    expect(byName.divers.map((row) => row.fullName)).toEqual(["Priya Sharma"]);
    expect(byName.total).toBe(1);

    const byEmail = await listDiverSummaries(db, shop.id, {
      query: "priya.sharma@mail",
    });
    expect(byEmail.divers).toHaveLength(1);

    const nobody = await listDiverSummaries(db, shop.id, { query: "zzz-no-such-diver" });
    expect(nobody.divers).toHaveLength(0);
    expect(nobody.total).toBe(0);
    // One empty page, not zero pages — the pager renders nothing at all here.
    expect(nobody.pageCount).toBe(1);
    expect(nobody.page).toBe(1);
  });

  /**
   * **What the roster prints is not what the roster stores.** `people.phone`
   * holds E.164 (`phoneForStorage`) and every staff surface shows a
   * grouped reading of it (`displayStoredPhone`), so the most natural gesture
   * there is — select the number off a diver's record, paste it into the search
   * box — compared `%+1 305 555 0651%` against `+13055550651` and returned an
   * empty list. Both sides are normalised to digits now
   * (`personSearchMatch`).
   */
  it("finds a diver by the grouped phone number the surfaces print", async () => {
    const { db, shop } = ctx;
    const diver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Pasted Number",
      phone: "305-555-0651",
    });
    if (!diver) throw new Error("diver setup failed");
    // Stored canonical, printed grouped — the two strings the staffer is
    // holding at once.
    expect(diver.phone).toBe("+13055550651");
    expect(displayStoredPhone(diver.phone)).toBe("+1 305 555 0651");

    const pasted = await listDiverSummaries(db, shop.id, { query: "+1 305 555 0651" });
    expect(pasted.divers.map((row) => row.id)).toContain(diver.id);
    expect(pasted.total).toBe(1);

    // The same number the other ways it reaches a search box: off a card, off a
    // caller ID with no calling code to type.
    const dashed = await listDiverSummaries(db, shop.id, { query: "305-555-0651" });
    expect(dashed.divers.map((row) => row.id)).toContain(diver.id);
    const bare = await listDiverSummaries(db, shop.id, { query: "3055550651" });
    expect(bare.divers.map((row) => row.id)).toContain(diver.id);
  });

  it("filters the roster to whoever still owes a safety contact", async () => {
    const { db, shop } = ctx;
    const target = (await listDiverSummaries(db, shop.id)).divers[0];
    if (!target) throw new Error("expected seeded divers");

    // Start the target with no contact so the baseline "missing contact" count
    // deterministically includes them, then measure it.
    await db
      .update(peopleWithRemoved)
      .set({ emergencyContactName: null, emergencyContactPhone: null })
      .where(eq(peopleWithRemoved.id, target.id));
    const baselineMissing = (await listDiverSummaries(db, shop.id, { filter: "missing_contact" }))
      .total;
    expect(baselineMissing).toBeGreaterThan(0);

    await db
      .update(peopleWithRemoved)
      .set({ emergencyContactName: "Kin Ono", emergencyContactPhone: "+1 305 555 0000" })
      .where(eq(peopleWithRemoved.id, target.id));

    // With a full contact now on file, the target leaves the "missing" view.
    const missing = await listDiverSummaries(db, shop.id, { filter: "missing_contact" });
    expect(missing.divers.some((row) => row.id === target.id)).toBe(false);
    expect(missing.total).toBe(baselineMissing - 1);
  });

  /**
   * "Needs attention" narrows the roster to the divers a staffer still owes a
   * look — a card awaiting review, or an imported card awaiting its one-tap
   * confirm (ADR 20260724-import-verified-cards). The row itself no longer
   * carries that count: the ledger's rows are a name, an exceptional badge and
   * one quiet fact (ADR 20260827-people-not-lists), and the chip is what says
   * why every row in this view is here. So the expectation is read straight
   * off `cards` (every kind) instead of off the row, which is the stronger
   * assertion anyway — it no longer proves the filter against a number the
   * same module computed.
   */
  it("filters the roster to whoever has a card waiting on a staffer", async () => {
    const { db, shop } = ctx;
    const roster = await listDiverSummaries(db, shop.id, { limit: 1000 });
    const rosterIds = new Set(roster.divers.map((row) => row.id));

    const waiting = new Set<string>();
    const collect = (
      rows: {
        personId: string;
        status: string;
        importedAt: Date | null;
        reviewedAt: Date | null;
        deletedAt: Date | null;
      }[],
    ) => {
      for (const row of rows) {
        if (row.deletedAt) continue;
        if (row.status === "pending" || (row.importedAt && !row.reviewedAt)) {
          if (rosterIds.has(row.personId)) waiting.add(row.personId);
        }
      }
    };
    collect(
      await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "level"), eq(cards.shopId, shop.id))),
    );
    collect(
      await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "specialty"), eq(cards.shopId, shop.id))),
    );
    collect(
      await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "nitrox"), eq(cards.shopId, shop.id))),
    );

    const flagged = await listDiverSummaries(db, shop.id, {
      filter: "needs_attention",
      limit: 1000,
    });
    const flaggedIds = new Set(flagged.divers.map((row) => row.id));
    expect(flagged.total).toBe(flagged.divers.length);
    expect(waiting.size).toBeGreaterThan(0);
    expect([...flaggedIds].sort()).toEqual([...waiting].sort());

    // Clearing the last waiting card takes that diver back out of the view.
    const targetId = [...waiting][0];
    if (!targetId) throw new Error("expected a diver with a waiting card");
    const reviewed = nowDate();
    for (const kind of ["level", "specialty", "nitrox"] as const) {
      await db
        .update(cards)
        .set({ reviewedByPersonId: sql`person_id`, status: "verified", reviewedAt: reviewed })
        .where(and(eq(cards.kind, kind), eq(cards.personId, targetId)));
    }
    const after = await listDiverSummaries(db, shop.id, {
      filter: "needs_attention",
      limit: 1000,
    });
    expect(after.divers.some((row) => row.id === targetId)).toBe(false);
    expect(after.total).toBe(flagged.total - 1);
  });

  it("filters the roster to whoever holds a seat on one of today's boats", async () => {
    const { db, shop } = ctx;
    const target = (await listDiverSummaries(db, shop.id)).divers[0];
    if (!target) throw new Error("expected seeded divers");

    // A departure at midday in the shop's own timezone, so the assertion is
    // about the shop's calendar day rather than the server's.
    const now = new Date("2026-08-03T16:00:00Z");
    const trip = await insertTrip(db, shop.id, {
      title: "Diving-today probe",
      startsAt: new Date("2026-08-03T14:00:00Z"),
      endsAt: new Date("2026-08-03T18:00:00Z"),
      capacity: 6,
    });

    const before = await listDiverSummaries(db, shop.id, {
      filter: "diving_today",
      timeZone: shop.timezone,
      now,
      limit: 1000,
    });
    expect(before.divers.some((row) => row.id === target.id)).toBe(false);

    const booking = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      personId: target.id,
    });
    expect(booking.ok).toBe(true);

    const booked = await listDiverSummaries(db, shop.id, {
      filter: "diving_today",
      timeZone: shop.timezone,
      now,
      limit: 1000,
    });
    expect(booked.divers.some((row) => row.id === target.id)).toBe(true);
    expect(booked.total).toBe(booked.divers.length);

    // Tomorrow the same seat is not today's work.
    const tomorrow = await listDiverSummaries(db, shop.id, {
      filter: "diving_today",
      timeZone: shop.timezone,
      now: new Date("2026-08-04T16:00:00Z"),
      limit: 1000,
    });
    expect(tomorrow.divers.some((row) => row.id === target.id)).toBe(false);

    // Nor is a cancelled departure a dive.
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, trip.id));
    const cancelled = await listDiverSummaries(db, shop.id, {
      filter: "diving_today",
      timeZone: shop.timezone,
      now,
      limit: 1000,
    });
    expect(cancelled.divers.some((row) => row.id === target.id)).toBe(false);
  });

  it("pages by number and never repeats or skips a diver", async () => {
    const { db, shop } = ctx;

    // The extended roster is well past DIVER_PAGE_SIZE, so fetch a limit large
    // enough to get every diver back in one page as ground truth.
    const all = await listDiverSummaries(db, shop.id, { limit: 1000 });
    expect(all.pageCount).toBe(1);
    expect(all.total).toBe(all.divers.length);

    const seen: string[] = [];
    const first = await listDiverSummaries(db, shop.id, { limit: 3 });
    expect(first.pageCount).toBe(Math.ceil(all.total / 3));
    for (let page = 1; page <= first.pageCount; page++) {
      const chunk = await listDiverSummaries(db, shop.id, { page, limit: 3 });
      expect(chunk.page).toBe(page);
      expect(chunk.divers.length).toBeLessThanOrEqual(3);
      seen.push(...chunk.divers.map((row) => row.id));
    }
    expect(seen).toEqual(all.divers.map((row) => row.id));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("goes back a page as well as forward — the whole point of dropping the cursor", async () => {
    const { db, shop } = ctx;
    const second = await listDiverSummaries(db, shop.id, { page: 2, limit: 3 });
    const backAgain = await listDiverSummaries(db, shop.id, { page: second.page - 1, limit: 3 });
    const first = await listDiverSummaries(db, shop.id, { page: 1, limit: 3 });
    expect(backAgain.divers.map((row) => row.id)).toEqual(first.divers.map((row) => row.id));
  });

  it("treats a nonsensical page as the first page and one past the end as the last", async () => {
    const { db, shop } = ctx;
    const first = await listDiverSummaries(db, shop.id, { page: 1, limit: 3 });
    for (const requested of [0, -3, Number.NaN]) {
      const clamped = await listDiverSummaries(db, shop.id, { page: requested, limit: 3 });
      expect(clamped.page).toBe(1);
      expect(clamped.divers.map((row) => row.id)).toEqual(first.divers.map((row) => row.id));
    }

    // A bookmarked page from a longer roster lands on the last real page with
    // rows on it, never an empty table under an impossible "Page 999 of 8".
    const last = await listDiverSummaries(db, shop.id, { page: 999, limit: 3 });
    expect(last.page).toBe(last.pageCount);
    expect(last.divers.length).toBeGreaterThan(0);
  });
});

describe("listBookableDivers (returning-diver picker)", () => {
  async function openTrip(db: AppDb, shopId: string) {
    const trips = await upcomingTripsWithCounts(db, shopId);
    const trip = trips.find((t) => t.booked < t.capacity);
    if (!trip) throw new Error("no open seeded trip");
    return trip;
  }

  it("returns nothing for an empty query", async () => {
    const { db, shop } = ctx;
    const trip = await openTrip(db, shop.id);
    expect(await listBookableDivers(db, shop.id, trip.id, { query: "  " })).toEqual([]);
  });

  it("finds a returning diver and carries their rental fit", async () => {
    const { db, shop } = ctx;
    const trip = await openTrip(db, shop.id);
    const diver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Marina Vega",
      email: "marina@example.com",
    });
    if (!diver) throw new Error("diver setup failed");
    await recordRentalFit(db, {
      shopId: shop.id,
      personId: diver.id,
      rentsBcd: true,
      rentsRegulator: true,
      rentsWetsuit: true,
      rentsMask: false,
      rentsFins: true,
      rentsWeights: true,
      rentsDiveComputer: false,
      rentsGopro: false,
      rentsDrysuit: false,
      rentsHood: false,
      rentsGloves: false,
      rentsTorch: false,
      rentsSmb: false,
      wetsuitSize: fitSize.parse("5 mm / M"),
    });

    const matches = await listBookableDivers(db, shop.id, trip.id, { query: "marina" });
    expect(matches.map((m) => m.person.fullName)).toEqual(["Marina Vega"]);
    expect(matches[0]?.rentalFit).toMatchObject({ wetsuitSize: "5 mm / M" });
  });

  it("excludes a diver already holding an active seat on the trip", async () => {
    const { db, shop } = ctx;
    const trip = await openTrip(db, shop.id);
    const diver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Booked Bianca",
      email: "bianca@example.com",
    });
    if (!diver) throw new Error("diver setup failed");

    expect(
      (await listBookableDivers(db, shop.id, trip.id, { query: "bianca" })).map(
        (m) => m.person.fullName,
      ),
    ).toEqual(["Booked Bianca"]);

    const booked = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      personId: diver.id,
    });
    expect(booked.ok).toBe(true);

    expect(await listBookableDivers(db, shop.id, trip.id, { query: "bianca" })).toEqual([]);
  });

  it("omits soft-deleted divers", async () => {
    const { db, shop } = ctx;
    const trip = await openTrip(db, shop.id);
    const diver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Gone Gary",
      email: "gary@example.com",
    });
    if (!diver) throw new Error("diver setup failed");
    await deleteDiver(db, shop.id, diver.id);
    expect(await listBookableDivers(db, shop.id, trip.id, { query: "gary" })).toEqual([]);
  });

  /**
   * The picker's own copy of the roster's defect: the panels that
   * drive it print `displayStoredPhone(match.phone)` beside each candidate
   * (`AddDiverSection`), so the number a staffer sees there is
   * the grouped one too.
   */
  it("finds a returning diver by the grouped phone number beside their name", async () => {
    const { db, shop } = ctx;
    const trip = await openTrip(db, shop.id);
    const diver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Regular Rosa",
      phone: "305-555-0652",
    });
    if (!diver) throw new Error("diver setup failed");

    const grouped = displayStoredPhone(diver.phone);
    expect(grouped).toBe("+1 305 555 0652");
    expect(
      (await listBookableDivers(db, shop.id, trip.id, { query: grouped })).map((m) => m.person.id),
    ).toEqual([diver.id]);
  });
});

/**
 * Diver erasure (ADR 20260802-diver-data-erasure) — the destructive
 * counterpart to `deleteDiver`'s reversible removal, which the tests above
 * deliberately keep asserting unchanged.
 *
 * The failure mode this suite exists to catch is a **miss**: one table left
 * un-scrubbed, still holding a name, a number, or a medical answer. So every
 * table the sweep claims is asserted on its own, from a fixture that populates
 * all of them, rather than spot-checked through a read helper that might filter
 * the leak out of view.
 */
