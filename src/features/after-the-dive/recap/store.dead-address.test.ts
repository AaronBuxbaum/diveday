import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { notificationDeliveries, peopleWithRemoved } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail, fakeSms } from "@/test/fakes";
import { sendDueRecaps } from "@/test/words-wiring";
import { recapFixtureContext } from "./store.test-support";

const ORIGIN = "https://diveday.test";
// One seeded database for the file and a rolled-back transaction per test.
const ctx = fileScopedShopContext({ realShop: true });
const recapContext = () => recapFixtureContext(ctx);
const rowsFor = (db: Awaited<ReturnType<typeof recapContext>>["db"], bookingId: string) =>
  db.select().from(notificationDeliveries).where(eq(notificationDeliveries.bookingId, bookingId));

describe("a recap whose email address is dead", () => {
  it("texts the recap instead when the diver's email address is dead (notifications-03)", async () => {
    const { db, bookingId, afterTrip } = await recapContext();
    await db
      .update(peopleWithRemoved)
      .set({ phone: "+13055557777" })
      .where(eq(peopleWithRemoved.email, "recap-rae@example.com"));
    const sms = fakeSms({ status: "sent", providerMessageId: "SM_recap_in" });
    const pass = () =>
      sendDueRecaps(db, {
        now: afterTrip,
        emailProvider: fakeEmail({
          status: "failed",
          retryable: false,
          errorCode: "recipient_suppressed",
        }).provider,
        smsProvider: sms.provider,
        appOrigin: ORIGIN,
      });
    await pass();
    await pass();
    expect(sms.sent.filter((m) => m.to === "+13055557777")).toHaveLength(1);
    const rows = await rowsFor(db, bookingId);
    expect(rows.map((row) => `${row.channel}:${row.status}`).sort()).toEqual([
      "email:failed",
      "sms:sent",
    ]);
  });
});
