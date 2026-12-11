import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { recordDeskLine } from "@/db/platform/operations";
import {
  activityEventsAllAudiences,
  peopleWithRemoved,
  todayReadMarkEvents,
  todayReadMarks,
} from "@/db/schema/index";
import { createTrip } from "@/db/trips/trips";
import { HOUR_MS } from "@/lib/time/clock";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { raceShop } from "@/test/postgres-shop";
import {
  acknowledgeTodayCatchUp,
  initializeTodayCatchUp,
  readTodayCatchUp,
} from "./today-catch-up";

const now = new Date("2031-05-12T10:00:00Z");

describePostgres("Today catch-up on PostgreSQL", () => {
  async function fixture() {
    const pg = await postgresTestDb();
    const shop = await raceShop(pg.db);
    const [person] = await pg.db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Reader" })
      .returning();
    if (!person) throw new Error("reader missing");
    const trip = await createTrip(pg.db, {
      shopId: shop.id,
      title: "Today boat",
      startsAt: now,
      endsAt: new Date(now.getTime() + 4 * HOUR_MS),
      capacity: 6,
    });
    if (!trip) throw new Error("trip missing");
    return {
      pg,
      shop,
      trip,
      input: { shopId: shop.id, personId: person.id, now, timeZone: "UTC" },
    };
  }

  it("rejects acknowledgement links between different shops", async () => {
    const a = await fixture();
    const shopB = await raceShop(a.pg.db);
    const [readerB] = await a.pg.db
      .insert(peopleWithRemoved)
      .values({ shopId: shopB.id, fullName: "Reader B" })
      .returning();
    const tripB = await createTrip(a.pg.db, {
      shopId: shopB.id,
      title: "Other boat",
      startsAt: now,
      endsAt: new Date(now.getTime() + 4 * HOUR_MS),
      capacity: 6,
    });
    if (!readerB || !tripB) throw new Error("other fixture missing");
    await initializeTodayCatchUp(a.pg.db, { ...a.input, eventIds: [] });
    await initializeTodayCatchUp(a.pg.db, {
      shopId: shopB.id,
      personId: readerB.id,
      now,
      timeZone: "UTC",
      eventIds: [],
    });
    await recordDeskLine(a.pg.db, {
      shopId: a.shop.id,
      tripId: a.trip.id,
      code: "desk_plan_changed",
      occurredAt: now,
    });
    await recordDeskLine(a.pg.db, {
      shopId: shopB.id,
      tripId: tripB.id,
      code: "desk_plan_changed",
      occurredAt: now,
    });
    const [markA] = await a.pg.db
      .select()
      .from(todayReadMarks)
      .where(eq(todayReadMarks.shopId, a.shop.id));
    const [markB] = await a.pg.db
      .select()
      .from(todayReadMarks)
      .where(eq(todayReadMarks.shopId, shopB.id));
    const [eventA] = await a.pg.db
      .select()
      .from(activityEventsAllAudiences)
      .where(
        and(
          eq(activityEventsAllAudiences.shopId, a.shop.id),
          eq(activityEventsAllAudiences.code, "desk_plan_changed"),
        ),
      );
    const [eventB] = await a.pg.db
      .select()
      .from(activityEventsAllAudiences)
      .where(
        and(
          eq(activityEventsAllAudiences.shopId, shopB.id),
          eq(activityEventsAllAudiences.code, "desk_plan_changed"),
        ),
      );
    if (!markA || !markB || !eventA || !eventB) throw new Error("fixture missing");
    await a.pg.db
      .insert(todayReadMarkEvents)
      .values({ shopId: a.shop.id, markId: markA.id, eventId: eventA.id });
    await a.pg.db
      .insert(todayReadMarkEvents)
      .values({ shopId: shopB.id, markId: markB.id, eventId: eventB.id });
    await expect(
      a.pg.db
        .insert(todayReadMarkEvents)
        .values({ shopId: a.shop.id, markId: markA.id, eventId: eventB.id }),
    ).rejects.toThrow();
    await expect(
      a.pg.db
        .insert(todayReadMarkEvents)
        .values({ shopId: a.shop.id, markId: markB.id, eventId: eventA.id }),
    ).rejects.toThrow();
  });

  it("shows a lower sequence event that commits after the acknowledged event", async () => {
    const { pg, shop, trip, input } = await fixture();
    await initializeTodayCatchUp(pg.db, { ...input, eventIds: [] });
    let release!: () => void;
    let written!: () => void;
    const holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inserted = new Promise<void>((resolve) => {
      written = resolve;
    });
    const first = pg.connect().transaction(async (tx) => {
      await recordDeskLine(tx, {
        shopId: shop.id,
        tripId: trip.id,
        code: "desk_plan_changed",
        occurredAt: now,
      });
      written();
      await holding;
    });
    try {
      await inserted;
      await recordDeskLine(pg.connect(), {
        shopId: shop.id,
        tripId: trip.id,
        code: "desk_meeting_point",
        occurredAt: now,
      });
      const snapshot = await readTodayCatchUp(pg.db, input);
      expect(snapshot.events.map((e) => e.kind)).toEqual(["meeting_point"]);
      await acknowledgeTodayCatchUp(pg.db, { ...input, eventIds: snapshot.snapshotIds });
    } finally {
      release();
      await first;
    }
    expect((await readTodayCatchUp(pg.db, input)).events.map((e) => e.kind)).toEqual([
      "plan_changed",
    ]);
  });

  it("initializes once and unions simultaneous acknowledgements", async () => {
    const { pg, shop, trip, input } = await fixture();
    const init = await Promise.all([
      initializeTodayCatchUp(pg.connect(), { ...input, eventIds: [] }),
      initializeTodayCatchUp(pg.connect(), { ...input, eventIds: [] }),
    ]);
    expect(init.sort()).toEqual([false, true]);
    await recordDeskLine(pg.db, {
      shopId: shop.id,
      tripId: trip.id,
      code: "desk_plan_changed",
      occurredAt: now,
    });
    await recordDeskLine(pg.db, {
      shopId: shop.id,
      tripId: trip.id,
      code: "desk_meeting_point",
      occurredAt: now,
    });
    const snapshot = await readTodayCatchUp(pg.db, input);
    expect(snapshot.snapshotIds).toHaveLength(2);
    await Promise.all(
      snapshot.snapshotIds.map((id) =>
        acknowledgeTodayCatchUp(pg.connect(), { ...input, eventIds: [id] }),
      ),
    );
    expect((await readTodayCatchUp(pg.db, input)).events).toEqual([]);
  });

  it("survives an event being pruned while its acknowledgement waits", async () => {
    const { pg, shop, trip, input } = await fixture();
    await initializeTodayCatchUp(pg.db, { ...input, eventIds: [] });
    await recordDeskLine(pg.db, {
      shopId: shop.id,
      tripId: trip.id,
      code: "desk_plan_changed",
      occurredAt: now,
    });
    const snapshot = await readTodayCatchUp(pg.db, input);
    const [id] = snapshot.snapshotIds;
    if (!id) throw new Error("event missing");
    let release!: () => void;
    let removed!: () => void;
    const holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    const deleted = new Promise<void>((resolve) => {
      removed = resolve;
    });
    const prune = pg.connect().transaction(async (tx) => {
      await tx.delete(activityEventsAllAudiences).where(eq(activityEventsAllAudiences.id, id));
      removed();
      await holding;
    });
    await deleted;
    const ack = acknowledgeTodayCatchUp(pg.connect(), { ...input, eventIds: [id] });
    try {
      await waitForLockWaiters(pg.db, 1);
    } finally {
      release();
      await prune;
    }
    expect(await ack).toBe(true);
    expect(await pg.db.select().from(todayReadMarkEvents)).toHaveLength(0);
  });
});
