import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { inboundMessages, peopleWithRemoved } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { DAY_MS } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { noteCancelByText } from "./cancel-by-text";

const ctx = fileScopedShopContext();
const PHONE = "+13055550909";

beforeEach(() => {
  vi.stubEnv("APP_HOST", "https://diveday.example");
});

async function seatWithPhone() {
  const { db, shop } = ctx;
  const reef = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find((t) =>
    t.title.startsWith("Two-Tank Reef — Molasses"),
  );
  if (!reef) throw new Error("demo reef trip missing");
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: reef.id,
      fullName: "Carla Cancel",
      email: "carla-cancel@example.com",
    },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  await db
    .update(peopleWithRemoved)
    .set({ phone: PHONE })
    .where(eq(peopleWithRemoved.email, "carla-cancel@example.com"));
  return { db, shop, reef, bookingId: party.bookings[0].bookingId };
}

describe("noteCancelByText (notifications-09)", () => {
  it("files the seat in the shop's Inbox and emails the diver their booking link", async () => {
    const { db, shop, reef, bookingId } = await seatWithPhone();
    const email = fakeEmail();
    const receivedAt = new Date(reef.startsAt.getTime() - 3 * DAY_MS);
    const input = { phone: PHONE, word: "CANCEL", receivedAt, providerMessageId: "sns-1" };
    expect(await noteCancelByText(db, input, email.provider)).toEqual({ seats: 1 });
    const [row] = await db
      .select()
      .from(inboundMessages)
      .where(eq(inboundMessages.bookingId, bookingId));
    expect(row).toMatchObject({ shopId: shop.id, keywordIntent: "cancel", body: "CANCEL" });
    const mails = email.sent.filter((n) => n.kind === "readiness_link");
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ purpose: "cancel_by_text", to: "carla-cancel@example.com" });

    // SNS redelivers: nothing new.
    expect(await noteCancelByText(db, input, email.provider)).toEqual({ seats: 0 });
    expect(email.sent.filter((n) => n.kind === "readiness_link")).toHaveLength(1);
  });

  it("files nothing for a seat more than a week out", async () => {
    const { db, reef, bookingId } = await seatWithPhone();
    await noteCancelByText(
      db,
      {
        phone: PHONE,
        word: "CANCEL",
        receivedAt: new Date(reef.startsAt.getTime() - 10 * DAY_MS),
        providerMessageId: "sns-2",
      },
      fakeEmail().provider,
    );
    expect(
      await db.select().from(inboundMessages).where(eq(inboundMessages.bookingId, bookingId)),
    ).toEqual([]);
  });
});
