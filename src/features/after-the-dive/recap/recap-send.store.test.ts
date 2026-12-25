import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { notificationDeliveries, peopleWithRemoved } from "@/db/schema";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeSms } from "@/test/fakes";
import { recordingSes } from "@/test/ses-fake";
import { sendDueRecaps, sendTripRecaps } from "@/test/words-wiring";
import { recapFixtureContext } from "./store.test-support";

const PHONE = "+13055557766";
const EMAIL = "recap@simulator.amazonses.com";
const ctx = fileScopedShopContext();

async function dueRecap(reach: { email: string | null } = { email: EMAIL }) {
  const { db, shop, reef, bookingId, afterTrip } = await recapFixtureContext(ctx, {
    fullName: "Wynn Held",
    email: EMAIL,
  });
  await db
    .update(peopleWithRemoved)
    .set({ phone: PHONE, email: reach.email })
    .where(eq(peopleWithRemoved.email, EMAIL));
  const ses = recordingSes();
  const sms = fakeSms();
  const options = {
    now: afterTrip,
    emailProvider: ses.provider,
    smsProvider: sms.provider,
    appOrigin: "https://diveday.test",
  };
  return {
    ses,
    texts: () => sms.sent.filter((message) => message.to === PHONE),
    pass: () => sendDueRecaps(db, options),
    press: () =>
      sendTripRecaps(db, {
        shopId: shop.id,
        tripId: reef.id,
        options,
      }),
    rows: () =>
      db
        .select()
        .from(notificationDeliveries)
        .where(eq(notificationDeliveries.bookingId, bookingId)),
  };
}

describe("a recap email the demo shop's hold kept back", () => {
  it("is not read as a dead address: no text stands in for it", async () => {
    const recap = await dueRecap();
    await recap.pass();
    expect(recap.ses.sent).toHaveLength(0);
    expect(recap.texts()).toHaveLength(0);
    expect(await recap.rows()).toEqual([
      expect.objectContaining({
        kind: "trip_recap",
        channel: "email",
        status: "failed",
        sendErrorCode: "demo_shop_held",
        sendHttpStatus: null,
        sendError: null,
      }),
    ]);
  });

  it("is settled: the next hourly pass leaves the row alone", async () => {
    const recap = await dueRecap();
    const first = await recap.pass();
    const [held] = await recap.rows();
    advanceClock();
    const second = await recap.pass();
    expect(await recap.rows()).toEqual([held]);
    expect(first.failed).toBeGreaterThan(0);
    expect(second.failed).toBe(0);
  });

  it("tells a staff press that it did not go, however often they press", async () => {
    const recap = await dueRecap();
    await recap.pass();
    const pressed = await recap.press();
    expect(pressed).toMatchObject({ ok: true, summary: { sent: 0 } });
    expect(pressed.ok && pressed.summary.failed).toBeGreaterThan(0);
  });
});

describe("a recap text the demo shop's hold kept back", () => {
  it("is recorded as held and settled, for a diver with only a phone", async () => {
    const recap = await dueRecap({ email: null });
    await recap.pass();
    const rows = await recap.rows();
    expect(rows).toEqual([
      expect.objectContaining({
        kind: "trip_recap",
        channel: "sms",
        status: "failed",
        sendErrorCode: "demo_shop_held",
      }),
    ]);
    advanceClock();
    await recap.pass();
    expect(await recap.rows()).toEqual(rows);
    expect(recap.texts()).toEqual([]);
  });
});
