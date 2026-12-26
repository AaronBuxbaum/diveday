import { and, eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  bookings,
  notificationDeliveries,
  notificationSendQueue,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import { createTrip, reinstateTrip } from "@/db/trips/trips";
import type { Notification } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { fakeEmail, fakeSms } from "@/test/fakes";

vi.mock("@/lib/messages/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/messages/notifications")>();
  return { ...actual, publicAppUrl: () => "https://diveday.example" };
});

const { sweepMinimumSeats } = await import("./minimum-seats");

const ctx = fileScopedShopContext({ realShop: true });

const NOW = new Date("2026-09-01T12:00:00Z");
/** 24h after `NOW`, so a 24-hour window puts the decision exactly at `NOW`. */
const TOMORROW = new Date("2026-09-02T12:00:00Z");

async function shortDeparture(
  divers: Array<{ name: string; email?: string; phone?: string }>,
  startsAt = TOMORROW,
  { db, shop }: Pick<typeof ctx, "db" | "shop"> = ctx,
) {
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Minimum-seat charter",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 3_600_000),
    capacity: 9,
    minimumBookings: 4,
    minimumDecisionHours: 24,
  });
  if (!trip) throw new Error("could not create the departure fixture");
  const bookingIds: string[] = [];
  for (const diver of divers) {
    const outcome = await createBooking(db, {
      shopId: shop.id,
      tripId: trip.id,
      actor: "staff",
      fullName: diver.name,
      email: diver.email,
    });
    if (!outcome.ok) throw new Error(`could not seat ${diver.name}`);
    bookingIds.push(outcome.bookingId);
    if (diver.phone) {
      await db
        .update(peopleWithRemoved)
        .set({ phone: diver.phone })
        .where(
          and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, diver.name)),
        );
    }
  }
  return { db, trip, bookingIds };
}

const mine = (sent: Notification[], tripId: string) =>
  sent.filter((n) => n.kind === "trip_minimum_not_met" && n.tripId === tripId);

describe("sweepMinimumSeats", () => {
  it("emails every diver through the send door and texts every phone (notifications-01, -13)", async () => {
    const { db, trip } = await shortDeparture([
      { name: "Ana Reyes", email: "ana-reyes@example.test", phone: "+13055550201" },
      { name: "Walk-In Wil", phone: "+13055550202" },
    ]);
    const email = fakeEmail();
    const sms = fakeSms();
    const summary = await sweepMinimumSeats(db, NOW, {
      provider: email.provider,
      texts: { smsProvider: sms.provider, whatsAppProviders: new Map() },
    });
    expect(mine(email.sent, trip.id).map((n) => ("to" in n ? n.to : null))).toEqual([
      "ana-reyes@example.test",
    ]);
    expect(
      sms.sent
        .filter((m) => m.to.startsWith("+1305555020"))
        .map((m) => m.to)
        .sort(),
    ).toEqual(["+13055550201", "+13055550202"]);
    expect(summary.notified).toBeGreaterThanOrEqual(2);
  });

  it("queues a throttled email for the drain instead of losing it", async () => {
    const { db, trip, bookingIds } = await shortDeparture([
      { name: "Cy Throttle", email: "cy-throttle@example.test" },
    ]);
    const throttled = fakeEmail({ status: "failed", retryable: true, errorCode: "throttled" });
    await sweepMinimumSeats(db, NOW, {
      provider: throttled.provider,
      texts: { smsProvider: fakeSms().provider, whatsAppProviders: new Map() },
    });
    expect(mine(throttled.sent, trip.id)).toHaveLength(1);
    const queued = await db
      .select({ id: notificationSendQueue.id })
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.bookingId, bookingIds[0]));
    expect(queued).toHaveLength(1);
  });

  it("records a walk-in with no email as not emailed", async () => {
    const { db, bookingIds } = await shortDeparture([{ name: "Wanda Walk-In" }]);
    await sweepMinimumSeats(db, NOW, {
      provider: fakeEmail().provider,
      texts: { smsProvider: fakeSms().provider, whatsAppProviders: new Map() },
    });
    const rows = await db
      .select({ status: notificationDeliveries.status })
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.bookingId, bookingIds[0]));
    expect(rows).toEqual([{ status: "not_configured" }]);
  });

  describe("a pass that stops part way", () => {
    const now = nowDate();
    const tomorrow = new Date(now.getTime() + 24 * 3_600_000);

    async function pass(at = now, db = ctx.db) {
      const email = fakeEmail();
      const sms = fakeSms();
      const run = () =>
        sweepMinimumSeats(db, at, {
          provider: email.provider,
          texts: { smsProvider: sms.provider, whatsAppProviders: new Map() },
        });
      return { email, sms, run };
    }

    const toldNames = (sent: Notification[], ...tripIds: string[]) =>
      tripIds
        .flatMap((id) => mine(sent, id))
        .map((n) => ("diverName" in n ? n.diverName : null))
        .sort();

    async function shopOutsideTheRolledBackTransaction() {
      const own = await seededShopContext();
      await own.db.update(shops).set({ isDemo: false }).where(eq(shops.id, own.shop.id));
      return own;
    }

    async function refuseRecordFor(db: AppDb, bookingId: string) {
      await db.execute(
        sql`create function refuse_told() returns trigger language plpgsql as $$ begin raise exception 'lost the database'; end $$`,
      );
      await db.execute(
        sql.raw(
          `create trigger refuse_told before insert on notification_deliveries for each row when (new.booking_id = '${bookingId}') execute function refuse_told()`,
        ),
      );
      return () => db.execute(sql`drop function refuse_told() cascade`);
    }

    it("tells every diver exactly once over two passes, and one bad boat does not stop the rest", async () => {
      const own = await shopOutsideTheRolledBackTransaction();
      const first = await shortDeparture(
        [
          { name: "Wil Walk-In" },
          { name: "Ana Early", email: "ana-early@example.test", phone: "+13055550211" },
        ],
        tomorrow,
        own,
      );
      const second = await shortDeparture(
        [{ name: "Ben Later", email: "ben-later@example.test", phone: "+13055550212" }],
        new Date(tomorrow.getTime() - 60_000),
        own,
      );
      const third = await shortDeparture(
        [{ name: "Cat Last", email: "cat-last@example.test" }],
        new Date(tomorrow.getTime() - 120_000),
        own,
      );
      const ids = [first.trip.id, second.trip.id, third.trip.id];
      const heal = await refuseRecordFor(own.db, first.bookingIds[0] ?? "");
      const broken = await pass(now, own.db);
      await expect(broken.run()).rejects.toThrow("minimum_seats_unfinished");
      expect(toldNames(broken.email.sent, second.trip.id, third.trip.id)).toEqual([
        "Ben Later",
        "Cat Last",
      ]);
      await heal();
      const resumed = await pass(now, own.db);
      expect((await resumed.run()).cancelled).toBe(0);
      expect(toldNames([...broken.email.sent, ...resumed.email.sent], ...ids)).toEqual([
        "Ana Early",
        "Ben Later",
        "Cat Last",
      ]);
      expect(
        [...broken.sms.sent, ...resumed.sms.sent]
          .map((m) => m.to)
          .filter((to) => to.startsWith("+1305555021"))
          .sort(),
      ).toEqual(["+13055550211", "+13055550212"]);
      const rows = await own.db
        .select({ bookingId: notificationDeliveries.bookingId })
        .from(notificationDeliveries)
        .where(
          and(
            eq(notificationDeliveries.channel, "email"),
            inArray(notificationDeliveries.bookingId, [
              ...first.bookingIds,
              ...second.bookingIds,
              ...third.bookingIds,
            ]),
          ),
        );
      expect(rows).toHaveLength(4);
    });

    it("does not text a phone again when only the email is still owed", async () => {
      const { db, shop } = ctx;
      const { trip, bookingIds } = await shortDeparture(
        [{ name: "Tia Texted", email: "tia-texted@example.test", phone: "+13055550221" }],
        tomorrow,
      );
      await (await pass()).run();
      await db
        .delete(notificationDeliveries)
        .where(
          and(
            eq(notificationDeliveries.shopId, shop.id),
            eq(notificationDeliveries.bookingId, bookingIds[0] ?? ""),
            eq(notificationDeliveries.channel, "email"),
          ),
        );
      const again = await pass();
      await again.run();
      expect(toldNames(again.email.sent, trip.id)).toEqual(["Tia Texted"]);
      expect(again.sms.sent.filter((m) => m.to === "+13055550221")).toEqual([]);
    });

    it("tells nobody about a departure staff called off themselves", async () => {
      const { db, trip } = await shortDeparture(
        [{ name: "Sid Staffed", email: "sid-staffed@example.test" }],
        tomorrow,
      );
      await db
        .update(tripsWithDeleted)
        .set({ status: "cancelled", cancelledAt: now })
        .where(eq(tripsWithDeleted.id, trip.id));
      const run = await pass();
      await run.run();
      expect(mine(run.email.sent, trip.id)).toEqual([]);
    });

    it("tells a diver again when a departure put back is called off a second time", async () => {
      const { db, shop } = ctx;
      const { trip } = await shortDeparture(
        [{ name: "Ada Again", email: "ada-again@example.test" }],
        tomorrow,
      );
      await (await pass()).run();
      await reinstateTrip(db, { shopId: shop.id, tripId: trip.id, actorPersonId: null });
      await db
        .update(tripsWithDeleted)
        .set({ minimumBookings: 4, minimumDecisionHours: 24 })
        .where(eq(tripsWithDeleted.id, trip.id));
      const later = await pass(new Date(now.getTime() + 3_600_000));
      await later.run();
      expect(toldNames(later.email.sent, trip.id)).toEqual(["Ada Again"]);
    });

    it("tells nobody when staff call off a departure put back after an automatic call-off", async () => {
      const { db, shop } = ctx;
      const { trip } = await shortDeparture(
        [{ name: "Remy Restored", email: "remy-restored@example.test" }],
        tomorrow,
      );
      await (await pass()).run();
      await reinstateTrip(db, { shopId: shop.id, tripId: trip.id, actorPersonId: null });
      const staffCall = new Date(now.getTime() + 1_800_000);
      await db
        .update(tripsWithDeleted)
        .set({
          status: "cancelled",
          cancelledAt: staffCall,
          minimumBookings: 4,
          minimumDecisionHours: 24,
        })
        .where(eq(tripsWithDeleted.id, trip.id));
      const later = await pass(new Date(now.getTime() + 3_600_000));
      await later.run();
      expect(mine(later.email.sent, trip.id)).toEqual([]);
    });

    it("leaves a diver who gave up their seat alone, and a boat that has already left", async () => {
      const own = await shopOutsideTheRolledBackTransaction();
      const { db, trip, bookingIds } = await shortDeparture(
        [{ name: "Gil Gone", email: "gil-gone@example.test" }],
        tomorrow,
        own,
      );
      const heal = await refuseRecordFor(own.db, bookingIds[0] ?? "");
      const broken = await pass(now, own.db);
      await broken.run();
      await heal();
      const sailed = await pass(new Date(tomorrow.getTime() + 1), own.db);
      await sailed.run();
      expect(mine(sailed.email.sent, trip.id)).toEqual([]);
      await db
        .update(bookings)
        .set({ status: "cancelled" })
        .where(eq(bookings.id, bookingIds[0] ?? ""));
      const resumed = await pass(now, own.db);
      await resumed.run();
      expect(mine(resumed.email.sent, trip.id)).toEqual([]);
    });
  });
});
