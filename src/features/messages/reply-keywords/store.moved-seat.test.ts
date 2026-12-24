import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { createBooking, moveBooking } from "@/db/bookings/bookings";
import { recordInboundMessage } from "@/db/messages/inbound-messages";
import { bookings, peopleWithRemoved } from "@/db/schema/index";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { NotificationProvider } from "@/lib/messages/notifications/index";
import { fileScopedShopContext } from "@/test/db";
import { confirmationCode } from "./rules";
import { handleInboundReplyKeyword } from "./store";

const DIVER = { fullName: "Nora Quinn", email: "nora@example.com", phone: "+1-305-555-0199" };
const accepting: NotificationProvider = {
  send: async () => ({ status: "sent", providerMessageId: "ses-1" }),
};

const ctx = fileScopedShopContext();

it("cancels nothing on a code asked for one departure once the seat sits on another", async () => {
  const { db, shop } = ctx;
  const upcoming = await upcomingTripsWithCounts(db, shop.id);
  const asked = upcoming.find((trip) => trip.title === "Two-Tank Reef — Christ of the Abyss");
  const elsewhere = upcoming.find(
    (trip) => asked && trip.id !== asked.id && trip.startsAt > asked.startsAt && !trip.courseId,
  );
  if (!asked || !elsewhere) throw new Error("expected two seeded trips");
  const booked = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: asked.id,
    ...DIVER,
  });
  if (!booked.ok) throw new Error("setup booking failed");
  const { bookingId } = booked;
  const [diver] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.email, DIVER.email)));
  if (!diver) throw new Error("setup diver missing");

  const now = new Date(asked.startsAt.getTime() - 24 * 60 * 60 * 1000);
  const reply = async (body: string, at: Date) => {
    const message = await recordInboundMessage(db, {
      shopId: shop.id,
      channel: "email",
      fromAddress: DIVER.email,
      body,
      receivedAt: at,
      providerMessageId: `moved-seat-${body}`,
      senderAuthenticated: true,
    });
    if (message.status !== "recorded") throw new Error(`unexpected ${message.status}`);
    return handleInboundReplyKeyword(db, {
      shopId: shop.id,
      inboundMessageId: message.id,
      now: at,
      provider: accepting,
    });
  };
  await reply("C", now);
  const code = confirmationCode(
    {
      shopId: shop.id,
      bookingId,
      personId: diver.id,
      channel: "email",
      toAddress: DIVER.email,
      tripId: asked.id,
      startsAt: asked.startsAt,
    },
    now.getTime(),
  );
  expect(
    await moveBooking(db, {
      shopId: shop.id,
      fromTripId: asked.id,
      toTripId: elsewhere.id,
      bookingId,
    }),
  ).toMatchObject({ ok: true });

  expect(await reply(code, new Date(now.getTime() + 60_000))).toBe("code_mismatch");
  const [seat] = await db
    .select({ status: bookings.status })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  expect(seat?.status).toBe("booked");
});
