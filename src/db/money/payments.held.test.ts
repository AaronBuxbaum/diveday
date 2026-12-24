import { describe, expect, it } from "vitest";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { sourcesDisagreeBecause } from "@/test/seat-source-check";
import { bookingPaymentsFor, getBookingPayment } from "./payments";

const ctx = fileScopedShopContext();

async function seat() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const [entry] = await getTripRoster(db, shop.id, reef.id);
  if (!entry) throw new Error("demo booking missing");
  return { db, shopId: shop.id, bookingId: entry.booking.id };
}

it("reads many seats' payments at once, leaving out a seat with none and another shop's", async () => {
  const { db, shopId, bookingId } = await seat();
  await setBookingPayment(db, {
    shopId,
    bookingId,
    status: "paid",
    currency: "usd",
    amountCents: 1000,
  });
  const ids = [bookingId, crypto.randomUUID()];
  expect(await bookingPaymentsFor(db, shopId, ids)).toEqual(
    new Map([[bookingId, await getBookingPayment(db, shopId, bookingId)]]),
  );
  expect(await bookingPaymentsFor(db, crypto.randomUUID(), ids)).toEqual(new Map());
});

describe("setBookingPayment amounts held by hand", () => {
  it("keeps a zero amount as zero, not as unknown", async () => {
    const { db, shopId, bookingId } = await seat();
    await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 0,
    });
    expect((await getBookingPayment(db, shopId, bookingId))?.amountCents).toBe(0);
  });

  it("holds the whole hand-taken amount of a paid seat", async () => {
    const { db, shopId, bookingId } = await seat();
    await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 1000,
    });
    expect((await getBookingPayment(db, shopId, bookingId))?.manualHeldCents).toBe(1000);
  });

  it("honours an explicit zero held by hand", async () => {
    sourcesDisagreeBecause("money taken by hand names none of it as held");
    const { db, shopId, bookingId } = await seat();
    await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 1000,
      manualHeldCents: 0,
    });
    expect((await getBookingPayment(db, shopId, bookingId))?.manualHeldCents).toBe(0);
  });

  it("holds nothing for a seat that is not paid", async () => {
    const { db, shopId, bookingId } = await seat();
    await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "unpaid",
      currency: "usd",
      amountCents: 1000,
    });
    expect((await getBookingPayment(db, shopId, bookingId))?.manualHeldCents).toBe(0);
  });

  it("holds nothing after a full refund, whatever the caller says", async () => {
    const { db, shopId, bookingId } = await seat();
    await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "refunded",
      currency: "usd",
      amountCents: 700,
      manualHeldCents: 500,
    });
    const payment = await getBookingPayment(db, shopId, bookingId);
    expect(payment?.manualHeldCents).toBe(0);
    expect(payment?.amountCents).toBe(0);
  });
});
