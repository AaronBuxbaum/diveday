import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import { notificationDeliveries, notificationSendQueue, peopleWithRemoved } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import type { Notification } from "@/lib/messages/notifications";
import { fileScopedShopContext } from "@/test/db";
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

async function shortDeparture(divers: Array<{ name: string; email?: string; phone?: string }>) {
  const { db, shop } = ctx;
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Minimum-seat charter",
    startsAt: TOMORROW,
    endsAt: new Date(TOMORROW.getTime() + 4 * 3_600_000),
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
});
