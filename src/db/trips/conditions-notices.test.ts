import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import type { Notification } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail, fakeSms } from "@/test/fakes";
import { sendConditionsNotices } from "./conditions-notices";
import { createTrip } from "./trips";

const ctx = fileScopedShopContext({ realShop: true });
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  vi.stubEnv("APP_HOST", "https://diveday.example");
});

async function departure(conditionsHold: boolean) {
  const { db, shop } = ctx;
  const startsAt = new Date(nowDate().getTime() + 30 * HOUR);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Hold Call Two-Tank",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR),
    capacity: 8,
    plannedDives: 2,
  });
  if (!trip) throw new Error("test trip could not be created");
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "Lucía Ruiz",
      email: "lucia@example.test",
    },
    { actor: "staff", shopId: shop.id, tripId: trip.id, fullName: "Phone Only Pete" },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  await db.update(tripsWithDeleted).set({ conditionsHold }).where(eq(tripsWithDeleted.id, trip.id));
  await db
    .update(peopleWithRemoved)
    .set({ locale: "es-ES" })
    .where(eq(peopleWithRemoved.email, "lucia@example.test"));
  await db
    .update(peopleWithRemoved)
    .set({ phone: "+13055550301" })
    .where(
      and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Phone Only Pete")),
    );
  return trip;
}

const ours = (sent: Notification[], tripId: string) =>
  sent.filter((n) => "tripId" in n && n.tripId === tripId);

describe("sendConditionsNotices (notifications-01, -11)", () => {
  it("emails the hold in the diver's own language and texts a phone-only diver", async () => {
    const trip = await departure(true);
    const email = fakeEmail();
    const sms = fakeSms();
    const outcome = await sendConditionsNotices(
      ctx.db,
      ctx.shop.id,
      {
        kind: "conditions_notice",
        tripId: trip.id,
        call: "hold",
        calledAt: nowDate().toISOString(),
      },
      {
        provider: email.provider,
        texts: { smsProvider: sms.provider, whatsAppProviders: new Map() },
      },
    );
    const mails = ours(email.sent, trip.id);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ kind: "trip_conditions_hold", locale: "es-ES" });
    const texts = sms.sent.filter((m) => m.to === "+13055550301");
    expect(texts).toHaveLength(1);
    expect(texts[0].body).toContain("conditions hold");
    expect(outcome).toEqual({ told: 2, failed: 0 });
  });

  it("says we're going once the hold is lifted", async () => {
    const trip = await departure(false);
    const email = fakeEmail();
    const sms = fakeSms();
    await sendConditionsNotices(
      ctx.db,
      ctx.shop.id,
      {
        kind: "conditions_notice",
        tripId: trip.id,
        call: "going",
        calledAt: nowDate().toISOString(),
      },
      {
        provider: email.provider,
        texts: { smsProvider: sms.provider, whatsAppProviders: new Map() },
      },
    );
    expect(ours(email.sent, trip.id).map((n) => n.kind)).toEqual(["trip_going"]);
    expect(sms.sent.filter((m) => m.to === "+13055550301")[0]?.body).toContain("hold is off");
  });

  it("tells nobody when the crew reversed the call before it left", async () => {
    const trip = await departure(false);
    const email = fakeEmail();
    const sms = fakeSms();
    const outcome = await sendConditionsNotices(
      ctx.db,
      ctx.shop.id,
      {
        kind: "conditions_notice",
        tripId: trip.id,
        call: "hold",
        calledAt: nowDate().toISOString(),
      },
      {
        provider: email.provider,
        texts: { smsProvider: sms.provider, whatsAppProviders: new Map() },
      },
    );
    expect(ours(email.sent, trip.id)).toHaveLength(0);
    expect(sms.sent).toHaveLength(0);
    expect(outcome).toEqual({ told: 0, failed: 0 });
  });
});
