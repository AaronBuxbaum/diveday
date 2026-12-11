import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import {
  activityEventsAllAudiences,
  orders,
  reviewModerationEvents,
  shops,
  tripChangeEvents,
  tripReviews,
  tripsWithDeleted,
} from "@/db/schema";
import { editTrip, getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { anonymizeDiver } from "@/features/records/anonymize";
import { ACTIVITY_REDACTED } from "@/lib/records/activity";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  listShopActivityPeople,
  pagedShopActivity,
  recordShopActivity,
  recordShopActivityWithin,
} from "./shop-activity";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`): every test here writes rows and
// reads them back, and nothing moves money or holds a lock.
const ctx = fileScopedShopContext();

const OTHER_SHOP = "99999999-8888-4777-8666-555555555555";

async function bookedSeat(db: AppDb, shopId: string) {
  const trip = (await upcomingTripsWithCounts(db, shopId)).find((row) => row.booked > 0);
  if (!trip) throw new Error("expected a booked trip");
  const [seat] = await getTripRoster(db, shopId, trip.id);
  const staff = await listStaff(db, shopId);
  const owner = staff.find((member) => member.roles.includes("owner"));
  if (!seat || !owner) throw new Error("expected seeded people");
  return { trip, seat, owner: owner.person };
}

/** Only the lines this test wrote: the seeded demo trail is there too. */
async function linesBy(db: AppDb, shopId: string, actorPersonId: string, kind?: "money") {
  return pagedShopActivity(db, shopId, { actorPersonId, kind }, { pageSize: 200 });
}

describe("recordShopActivity", () => {
  it("names the actor and the diver, and files a seat line on its booking", async () => {
    const { db, shop } = ctx;
    const { trip, seat, owner } = await bookedSeat(db, shop.id);

    expect(
      await recordShopActivity(db, {
        shopId: shop.id,
        actorPersonId: owner.id,
        write: { code: "payment_waived", bookingId: seat.booking.id },
      }),
    ).toBe(true);

    const [row] = await db
      .select()
      .from(activityEventsAllAudiences)
      .where(
        and(
          eq(activityEventsAllAudiences.shopId, shop.id),
          eq(activityEventsAllAudiences.code, "payment_waived"),
        ),
      );
    // The booking is the handle `anonymizeDiver` redacts a named line by.
    expect(row).toMatchObject({
      tripId: trip.id,
      bookingId: seat.booking.id,
      actorPersonId: owner.id,
      params: { actor: owner.fullName, diver: seat.person.fullName },
    });
  });

  it("files an order refund on the order and its customer, with no name in it", async () => {
    const { db, shop } = ctx;
    const { seat, owner } = await bookedSeat(db, shop.id);
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId: seat.person.id,
        createdByPersonId: owner.id,
        currency: "usd",
        totalCents: 12000,
        collection: "cash",
      })
      .returning();
    if (!order) throw new Error("order not written");

    expect(
      await recordShopActivity(db, {
        shopId: shop.id,
        actorPersonId: owner.id,
        write: { code: "order_refunded", orderId: order.id },
      }),
    ).toBe(true);

    const log = await linesBy(db, shop.id, owner.id, "money");
    const line = log.rows.find((row) => row.code === "order_refunded");
    expect(line).toMatchObject({
      orderId: order.id,
      subjectPersonId: seat.person.id,
      actorName: owner.fullName,
      params: { actor: owner.fullName },
    });
  });

  it("files counter money on the order, the method in the code, under money", async () => {
    // Recording payment at the counter stops Stripe collecting for good, so
    // the owner can see which staffer did it (security review of layer r4-3).
    const { db, shop } = ctx;
    const { seat, owner } = await bookedSeat(db, shop.id);
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId: seat.person.id,
        createdByPersonId: owner.id,
        currency: "usd",
        totalCents: 34000,
        collection: "card_machine",
      })
      .returning();
    if (!order) throw new Error("order not written");

    for (const code of ["order_paid_cash", "order_paid_card_machine"] as const) {
      expect(
        await recordShopActivity(db, {
          shopId: shop.id,
          actorPersonId: owner.id,
          write: { code, orderId: order.id },
        }),
      ).toBe(true);
    }
    const log = await linesBy(db, shop.id, owner.id, "money");
    for (const code of ["order_paid_cash", "order_paid_card_machine"]) {
      expect(log.rows.find((row) => row.code === code)).toMatchObject({
        orderId: order.id,
        subjectPersonId: seat.person.id,
        params: { actor: owner.fullName },
      });
    }
  });

  it("writes nothing about another shop's seat, order or departure, or for an outsider", async () => {
    const { db, shop } = ctx;
    const { trip, seat, owner } = await bookedSeat(db, shop.id);

    for (const write of [
      { code: "seat_refunded", bookingId: seat.booking.id },
      { code: "departure_moved", tripId: trip.id },
    ] as const) {
      expect(
        await recordShopActivity(db, { shopId: OTHER_SHOP, actorPersonId: owner.id, write }),
      ).toBe(false);
    }
    // A real shop, an actor who is not one of its people.
    expect(
      await recordShopActivity(db, {
        shopId: shop.id,
        actorPersonId: OTHER_SHOP,
        write: { code: "departure_moved", tripId: trip.id },
      }),
    ).toBe(false);
    expect(
      await recordShopActivity(db, {
        shopId: shop.id,
        actorPersonId: owner.id,
        write: { code: "order_refunded", orderId: "not-a-uuid" },
      }),
    ).toBe(false);
  });

  it("never fails the act it describes when the database refuses the line", async () => {
    const { db, shop } = ctx;
    const { owner } = await bookedSeat(db, shop.id);
    // A refund has already moved money by the time its line is written; a
    // dropped connection must cost the line, not the staffer's success page.
    const broken = {
      select: () => {
        throw new Error("connection reset");
      },
    } as unknown as AppDb;
    expect(
      await recordShopActivity(broken, {
        shopId: shop.id,
        actorPersonId: owner.id,
        write: { code: "order_refunded", orderId: owner.id },
      }),
    ).toBe(false);
  });

  it("leaves the edit committed when the line inside its savepoint fails (#2396)", async () => {
    const { db, shop } = ctx;
    const { owner } = await bookedSeat(db, shop.id);
    const name = `Activity savepoint ${owner.id.slice(0, 8)}`;
    await db.transaction(async (tx) => {
      await tx.update(shops).set({ name }).where(eq(shops.id, shop.id));
      // An actor who is no one: the line's insert is refused inside its own
      // savepoint, and the transaction around it must carry on.
      const written = await recordShopActivityWithin(tx, {
        shopId: shop.id,
        actorPersonId: "00000000-0000-4000-8000-000000000000",
        write: { code: "order_refunded", orderId: owner.id },
      });
      expect(written).toBe(false);
    });
    const [after] = await db.select({ name: shops.name }).from(shops).where(eq(shops.id, shop.id));
    expect(after?.name).toBe(name);
  });

  it("files a moved line when the details form changes a departure's time, and none otherwise (#2313)", async () => {
    const { db, shop } = ctx;
    const { trip, owner } = await bookedSeat(db, shop.id);
    const moved = async () =>
      db
        .select({
          id: activityEventsAllAudiences.id,
          actor: activityEventsAllAudiences.actorPersonId,
        })
        .from(activityEventsAllAudiences)
        .where(
          and(
            eq(activityEventsAllAudiences.shopId, shop.id),
            eq(activityEventsAllAudiences.tripId, trip.id),
            eq(activityEventsAllAudiences.code, "departure_moved"),
          ),
        );
    const before = (await moved()).length;
    const save = (startsAt: Date, endsAt: Date, title = trip.title) =>
      editTrip(db, shop.id, trip.id, {
        title,
        startsAt,
        endsAt,
        capacity: trip.capacity,
        plannedDives: trip.plannedDives,
        changeActorPersonId: owner.id,
      });

    // Same times, a new title: not a move.
    expect(await save(trip.startsAt, trip.endsAt, `${trip.title} (renamed)`)).toMatchObject({
      ok: true,
    });
    expect(await moved()).toHaveLength(before);

    const hour = 3_600_000;
    expect(
      await save(new Date(trip.startsAt.getTime() + hour), new Date(trip.endsAt.getTime() + hour)),
    ).toMatchObject({ ok: true });
    const lines = await moved();
    expect(lines).toHaveLength(before + 1);
    expect(lines.filter((line) => line.actor === owner.id)).toHaveLength(1);

    // Only the return time changing is a move too.
    expect(
      await save(
        new Date(trip.startsAt.getTime() + hour),
        new Date(trip.endsAt.getTime() + 2 * hour),
      ),
    ).toMatchObject({ ok: true });
    expect(await moved()).toHaveLength(before + 2);
  });

  it("records a departure deleted after the delete it describes", async () => {
    const { db, shop } = ctx;
    const { trip, owner } = await bookedSeat(db, shop.id);
    await db
      .update(tripsWithDeleted)
      .set({ deletedAt: nowDate() })
      .where(eq(tripsWithDeleted.id, trip.id));

    expect(
      await recordShopActivity(db, {
        shopId: shop.id,
        actorPersonId: owner.id,
        write: { code: "departure_deleted", tripId: trip.id },
      }),
    ).toBe(true);

    const log = await pagedShopActivity(
      db,
      shop.id,
      { actorPersonId: owner.id, kind: "departures" },
      { pageSize: 200 },
    );
    // Still named, and marked as having no page to link to.
    expect(log.rows.find((row) => row.code === "departure_deleted")).toMatchObject({
      tripId: trip.id,
      tripTitle: trip.title,
      tripLive: false,
    });
  });
});

describe("pagedShopActivity", () => {
  it("reads the three trails as one log, each line naming who did it", async () => {
    const { db, shop } = ctx;
    const { trip, seat, owner } = await bookedSeat(db, shop.id);
    const [review] = await db
      .insert(tripReviews)
      .values({
        shopId: shop.id,
        bookingId: seat.booking.id,
        tripId: trip.id,
        personId: seat.person.id,
        rating: 5,
      })
      .returning({ id: tripReviews.id });
    if (!review) throw new Error("review not written");

    await db.insert(reviewModerationEvents).values({
      shopId: shop.id,
      reviewId: review.id,
      action: "hidden",
      reason: "spam",
      recordedByPersonId: owner.id,
    });
    await db.insert(tripChangeEvents).values({
      shopId: shop.id,
      tripId: trip.id,
      kind: "meeting_point",
      source: "shop",
      afterValue: { label: "Dock B" },
      actorPersonId: owner.id,
    });
    await recordShopActivity(db, {
      shopId: shop.id,
      actorPersonId: owner.id,
      write: { code: "departure_moved", tripId: trip.id },
    });

    const log = await pagedShopActivity(
      db,
      shop.id,
      { actorPersonId: owner.id },
      { pageSize: 200 },
    );
    const sources = new Set(log.rows.map((row) => row.source));
    expect(sources).toEqual(new Set(["activity", "review", "trip_change"]));
    for (const row of log.rows) expect(row.actorName).toBe(owner.fullName);
    expect(log.rows.find((row) => row.source === "trip_change")).toMatchObject({
      code: "meeting_point",
      tripId: trip.id,
      tripLive: true,
    });

    // The kind filter keeps one trail's lines and drops the others whole.
    const reviews = await pagedShopActivity(
      db,
      shop.id,
      { actorPersonId: owner.id, kind: "reviews" },
      { pageSize: 200 },
    );
    expect(reviews.rows.map((row) => row.source)).toEqual(["review"]);
    expect(reviews.total).toBe(1);
  });

  it("leaves out a plan change nobody is named on", async () => {
    const { db, shop } = ctx;
    const { trip } = await bookedSeat(db, shop.id);
    const before = (await pagedShopActivity(db, shop.id, { kind: "departures" })).total;
    await db.insert(tripChangeEvents).values({
      shopId: shop.id,
      tripId: trip.id,
      kind: "conditions",
      source: "crew",
      afterValue: { note: "Flat" },
      actorPersonId: null,
    });
    expect((await pagedShopActivity(db, shop.id, { kind: "departures" })).total).toBe(before);
  });

  it("counts exactly what it pages, under a date window", async () => {
    const { db, shop } = ctx;
    const { trip, owner } = await bookedSeat(db, shop.id);
    const now = nowDate();
    const longAgo = new Date(now.getTime() - 400 * 24 * 60 * 60 * 1000);
    await db.insert(activityEventsAllAudiences).values([
      {
        shopId: shop.id,
        tripId: trip.id,
        actorPersonId: owner.id,
        code: "departure_moved",
        params: { actor: owner.fullName },
        occurredAt: longAgo,
      },
      {
        shopId: shop.id,
        tripId: trip.id,
        actorPersonId: owner.id,
        code: "departure_copied",
        params: { actor: owner.fullName },
        occurredAt: now,
      },
    ]);

    const recent = await pagedShopActivity(
      db,
      shop.id,
      {
        actorPersonId: owner.id,
        from: new Date(now.getTime() - 24 * 60 * 60 * 1000),
        to: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      },
      { pageSize: 200 },
    );
    expect(recent.rows.some((row) => row.code === "departure_copied")).toBe(true);
    expect(recent.rows.some((row) => row.code === "departure_moved")).toBe(false);
    expect(recent.total).toBe(recent.rows.length);

    const firstPage = await pagedShopActivity(db, shop.id, {}, { pageSize: 3 });
    expect(firstPage.rows).toHaveLength(3);
    expect(firstPage.pageCount).toBe(Math.ceil(firstPage.total / 3));
    // Newest first.
    const times = firstPage.rows.map((row) => row.occurredAt.getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  it("reads nothing through another shop, a malformed id, or another shop's actor", async () => {
    const { db, shop } = ctx;
    const { owner } = await bookedSeat(db, shop.id);
    expect((await pagedShopActivity(db, shop.id)).total).toBeGreaterThan(0);
    expect(await pagedShopActivity(db, OTHER_SHOP)).toMatchObject({ total: 0, rows: [] });
    expect(await pagedShopActivity(db, shop.id, { actorPersonId: "not-a-uuid" })).toMatchObject({
      total: 0,
      rows: [],
    });
    expect(await pagedShopActivity(db, OTHER_SHOP, { actorPersonId: owner.id })).toMatchObject({
      total: 0,
      rows: [],
    });
  });

  it("offers the shop's staff, and nobody else, as the people to filter by", async () => {
    const { db, shop } = ctx;
    const staff = await listStaff(db, shop.id);
    const offered = await listShopActivityPeople(db, shop.id);
    expect(offered.length).toBeGreaterThan(0);
    expect(new Set(offered.map((person) => person.id))).toEqual(
      new Set(staff.map((member) => member.person.id)),
    );
    expect(await listShopActivityPeople(db, OTHER_SHOP)).toEqual([]);
  });
});

/**
 * **A deleted diver's name never comes back through the log.** The lines this
 * module writes carry the handle the erasure sweeps by, so after
 * `anonymizeDiver` the whole log — every trail, every name joined — holds the
 * name nowhere.
 */
describe("erasure", () => {
  it("leaves no trace of an erased diver's name anywhere in the log", async () => {
    const { db, shop } = ctx;
    const { seat, owner } = await bookedSeat(db, shop.id);
    const name = seat.person.fullName;

    for (const code of ["seat_refunded", "payment_marked_refunded"] as const) {
      await recordShopActivity(db, {
        shopId: shop.id,
        actorPersonId: owner.id,
        write: { code, bookingId: seat.booking.id },
      });
    }
    const before = await pagedShopActivity(db, shop.id, {}, { pageSize: 500 });
    expect(JSON.stringify(before.rows)).toContain(name);

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: seat.person.id,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const after = await pagedShopActivity(db, shop.id, {}, { pageSize: 500 });
    expect(after.total).toBe(before.total);
    expect(JSON.stringify(after.rows)).not.toContain(name);
    const theirs = await db
      .select()
      .from(activityEventsAllAudiences)
      .where(eq(activityEventsAllAudiences.bookingId, seat.booking.id));
    for (const row of theirs) expect(row).toMatchObject(ACTIVITY_REDACTED);
  });

  /**
   * An `order_refunded` line is about the staffer who refunded,
   * and names the customer only by `subject_person_id`. Erasing the customer
   * takes that pointer and nothing else, so the log still says who refunded.
   */
  it("keeps who refunded an erased customer's order, and drops the customer", async () => {
    const { db, shop } = ctx;
    const { seat, owner } = await bookedSeat(db, shop.id);
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId: seat.person.id,
        createdByPersonId: owner.id,
        currency: "usd",
        totalCents: 9000,
        collection: "cash",
      })
      .returning();
    if (!order) throw new Error("order not written");
    await recordShopActivity(db, {
      shopId: shop.id,
      actorPersonId: owner.id,
      write: { code: "order_refunded", orderId: order.id },
    });
    // A stray customer-identifying value on the same line goes too.
    await db
      .update(activityEventsAllAudiences)
      .set({ params: { actor: owner.fullName, diver: seat.person.fullName } })
      .where(
        and(
          eq(activityEventsAllAudiences.orderId, order.id),
          eq(activityEventsAllAudiences.code, "order_refunded"),
        ),
      );

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: seat.person.id,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const [row] = await db
      .select()
      .from(activityEventsAllAudiences)
      .where(
        and(
          eq(activityEventsAllAudiences.orderId, order.id),
          eq(activityEventsAllAudiences.shopId, shop.id),
        ),
      );
    expect(row).toMatchObject({
      code: "order_refunded",
      actorPersonId: owner.id,
      subjectPersonId: null,
      params: { actor: owner.fullName },
    });
    expect(JSON.stringify(row?.params)).not.toContain(seat.person.fullName);
    const log = await linesBy(db, shop.id, owner.id, "money");
    expect(log.rows.find((line) => line.orderId === order.id)).toMatchObject({
      code: "order_refunded",
      actorName: owner.fullName,
      subjectPersonId: null,
    });
  });

  it("still redacts a refund line the erased person wrote themselves", async () => {
    const { db, shop } = ctx;
    const { seat, owner } = await bookedSeat(db, shop.id);
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId: owner.id,
        createdByPersonId: owner.id,
        currency: "usd",
        totalCents: 4000,
        collection: "cash",
      })
      .returning();
    if (!order) throw new Error("order not written");
    // Written by hand: no path lets a diver refund, but the sweep must not
    // depend on that.
    await db.insert(activityEventsAllAudiences).values({
      shopId: shop.id,
      orderId: order.id,
      actorPersonId: seat.person.id,
      subjectPersonId: seat.person.id,
      code: "order_refunded",
      params: { actor: seat.person.fullName },
    });

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: seat.person.id,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const [row] = await db
      .select()
      .from(activityEventsAllAudiences)
      .where(
        and(
          eq(activityEventsAllAudiences.orderId, order.id),
          eq(activityEventsAllAudiences.shopId, shop.id),
        ),
      );
    expect(row).toMatchObject(ACTIVITY_REDACTED);
  });
});
