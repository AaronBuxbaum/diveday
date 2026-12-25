import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import { recordSmsKeyword } from "@/db/messages/sms-opt-outs";
import { peopleWithRemoved, shops } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { markPhoneRunningLate } from "@/features/boarding/running-late";
import { fileScopedShopContext } from "@/test/db";
import { fakeSms } from "@/test/fakes";
import { answerLateByText } from "./late-answer";

const ctx = fileScopedShopContext({ realShop: true });
const PHONE = "+13055550771";

async function seatWithPhone(locale: string | null) {
  const { db, shop } = ctx;
  const reef = (await upcomingTripsWithCounts(db, shop.id)).find(
    (trip) => trip.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!reef) throw new Error("demo reef trip missing");
  const email = `late-${(locale ?? "none").toLowerCase()}@example.com`;
  const booked = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: reef.id,
    fullName: "Lola Late",
    email,
    phone: PHONE,
  });
  if (!booked.ok) throw new Error("booking failed");
  await db.update(peopleWithRemoved).set({ locale }).where(eq(peopleWithRemoved.email, email));
  return { db, now: new Date(reef.startsAt.getTime() - 30 * 60 * 1000) };
}

describe("answerLateByText", () => {
  it("answers a LATE that marked a seat, in the diver's own language", async () => {
    const { db, now } = await seatWithPhone("es-ES");
    const outcome = await markPhoneRunningLate(db, { phone: PHONE, now });
    expect(outcome.status).toBe("marked");
    const sms = fakeSms();

    expect(await answerLateByText(db, { phone: PHONE, outcome }, sms.provider)).toBe("answered");
    expect(sms.sent).toEqual([{ to: PHONE, body: expect.stringContaining("llegas tarde") }]);
  });

  it("says nothing when the LATE matched no seat", async () => {
    const sms = fakeSms();
    const answer = await answerLateByText(
      ctx.db,
      { phone: PHONE, outcome: { status: "closed" } },
      sms.provider,
    );
    expect(answer).toBe("silent");
    expect(sms.sent).toEqual([]);
  });

  it("answers nobody from a demo shop", async () => {
    const { db, now } = await seatWithPhone(null);
    await db.update(shops).set({ isDemo: true }).where(eq(shops.id, ctx.shop.id));
    const outcome = await markPhoneRunningLate(db, { phone: PHONE, now });
    const sms = fakeSms();
    expect(await answerLateByText(db, { phone: PHONE, outcome }, sms.provider)).toBe("silent");
    expect(sms.sent).toEqual([]);
  });

  it("never texts a number on the STOP list", async () => {
    const { db, now } = await seatWithPhone(null);
    const outcome = await markPhoneRunningLate(db, { phone: PHONE, now });
    await recordSmsKeyword(db, { phone: PHONE, optedOut: true, keywordAt: now });
    const sms = fakeSms();
    expect(await answerLateByText(db, { phone: PHONE, outcome }, sms.provider)).toBe("silent");
    expect(sms.sent).toEqual([]);
  });
});
