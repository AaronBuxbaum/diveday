import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { revokeBookingCapabilities } from "@/db/bookings/booking-capability-lifecycle";
import { bookings } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { markArrived } from "@/test/arrivals";
import { fileScopedShopContext, unseededTestDb } from "@/test/db";
import { countQueries } from "@/test/query-count";
import { tripCreditTestFixture } from "@/test/trip-credit-fixture";
import { tripCreditBookingOptions } from "./options";
import { redeemOwnTripCredit } from "./self-service";
import { grantTripCredit, readTripCredit, redeemTripCredit } from "./store";

const ctx = fileScopedShopContext();

it("does not spend credit on an expired hold awaiting the sweep", async () => {
  const f = await tripCreditTestFixture(ctx.db, ctx.shop);
  await grantTripCredit(f.db, f.grant);
  const link = await issueBookingCapability(f.db, {
    shopId: f.shop.id,
    bookingId: f.booking.id,
    purpose: "readiness",
    delivered: true,
  });
  if (!link) throw new Error("missing delivered link");
  await f.db
    .update(bookings)
    .set({ groupHoldUntil: new Date(nowDate().getTime() - 1000) })
    .where(eq(bookings.id, f.booking.id));
  expect(
    await redeemOwnTripCredit(f.db, {
      token: link.token,
      attemptId: randomUUID(),
      currency: "usd",
      expectedFareCents: 10_000,
    }),
  ).toMatchObject({ ok: false });
  expect(await redeemTripCredit(f.db, f.redeem)).toMatchObject({
    ok: false,
    reason: "unavailable",
  });
  expect(
    await tripCreditBookingOptions(f.db, {
      shopId: f.shop.id,
      personId: f.diver.id,
      bookingId: f.booking.id,
    }),
  ).toEqual([]);
  expect((await readTripCredit(f.db, f.shop.id, f.diver.id, "usd")).balanceCents).toBe(10_000);
});

it("spends credit on a checked-in seat whose hold time has passed", async () => {
  const f = await tripCreditTestFixture(ctx.db, ctx.shop);
  await grantTripCredit(f.db, f.grant);
  await f.db
    .update(bookings)
    .set({ groupHoldUntil: new Date(nowDate().getTime() - 1000) })
    .where(eq(bookings.id, f.booking.id));
  await markArrived(f.db, f.booking.id);
  expect(
    await tripCreditBookingOptions(f.db, {
      shopId: f.shop.id,
      personId: f.diver.id,
      bookingId: f.booking.id,
    }),
  ).toMatchObject([{ bookingId: f.booking.id, fareCents: 10_000 }]);
  expect(await redeemTripCredit(f.db, f.redeem)).toMatchObject({ ok: true });
});

it("refuses credit exactly at the hold deadline", async () => {
  const f = await tripCreditTestFixture(ctx.db, ctx.shop);
  await grantTripCredit(f.db, f.grant);
  const link = await issueBookingCapability(f.db, {
    shopId: f.shop.id,
    bookingId: f.booking.id,
    purpose: "readiness",
    delivered: true,
  });
  if (!link) throw new Error("missing delivered link");
  await f.db
    .update(bookings)
    .set({ groupHoldUntil: nowDate() })
    .where(eq(bookings.id, f.booking.id));
  expect(
    await redeemOwnTripCredit(f.db, {
      token: link.token,
      attemptId: randomUUID(),
      currency: "usd",
      expectedFareCents: 10_000,
    }),
  ).toMatchObject({ ok: false, reason: "unavailable" });
});

it("settles before the deadline and acknowledges a matching retry afterward", async () => {
  const f = await tripCreditTestFixture(ctx.db, ctx.shop);
  await grantTripCredit(f.db, f.grant);
  const link = await issueBookingCapability(f.db, {
    shopId: f.shop.id,
    bookingId: f.booking.id,
    purpose: "readiness",
    delivered: true,
  });
  if (!link) throw new Error("missing delivered link");
  await f.db
    .update(bookings)
    .set({ groupHoldUntil: new Date(nowDate().getTime() + 1000) })
    .where(eq(bookings.id, f.booking.id));
  const input = {
    token: link.token,
    attemptId: randomUUID(),
    currency: "usd" as const,
    expectedFareCents: 10_000,
  };
  expect(await redeemOwnTripCredit(f.db, input)).toMatchObject({ ok: true, replay: false });
  const [seat] = await f.db.select().from(bookings).where(eq(bookings.id, f.booking.id));
  expect(seat.groupHoldUntil).toBeNull();
  await f.db
    .update(bookings)
    .set({ groupHoldUntil: new Date(nowDate().getTime() - 1000) })
    .where(eq(bookings.id, f.booking.id));
  expect(await redeemOwnTripCredit(f.db, input)).toMatchObject({ ok: true, replay: true });
});

it("lets the delivered link spend only its own full fare, once", async () => {
  const f = await tripCreditTestFixture(ctx.db, ctx.shop);
  await grantTripCredit(f.db, f.grant);
  const link = await issueBookingCapability(f.db, {
    shopId: f.shop.id,
    bookingId: f.booking.id,
    purpose: "readiness",
    delivered: true,
  });
  if (!link) throw new Error("missing delivered link");
  const attemptId = randomUUID();
  const input = {
    token: link.token,
    attemptId,
    expectedFareCents: 10_000,
    currency: "usd" as const,
  };
  expect(await redeemOwnTripCredit(f.db, input)).toMatchObject({
    ok: true,
    balanceCents: 0,
    replay: false,
  });
  expect(await redeemOwnTripCredit(f.db, input)).toMatchObject({ ok: true, replay: true });
  expect(await redeemOwnTripCredit(f.db, { ...input, expectedFareCents: 9_999 })).toMatchObject({
    ok: false,
    reason: "changed",
  });
  expect((await readTripCredit(f.db, f.shop.id, f.diver.id, "usd")).balanceCents).toBe(0);
});

it("refuses an undelivered, revoked, or held link without spending credit", async () => {
  const f = await tripCreditTestFixture(ctx.db, ctx.shop);
  await grantTripCredit(f.db, f.grant);
  const browser = await issueBookingCapability(f.db, {
    shopId: f.shop.id,
    bookingId: f.booking.id,
    purpose: "readiness",
  });
  const delivered = await issueBookingCapability(f.db, {
    shopId: f.shop.id,
    bookingId: f.booking.id,
    purpose: "readiness",
    delivered: true,
  });
  if (!browser || !delivered) throw new Error("missing links");
  const spend = (token: string) =>
    redeemOwnTripCredit(f.db, {
      token,
      attemptId: randomUUID(),
      expectedFareCents: 10_000,
      currency: "usd",
    });
  expect(await spend(browser.token)).toMatchObject({ ok: false });
  await f.db
    .update(bookings)
    .set({ identityUnconfirmedAt: new Date("2026-01-01") })
    .where(eq(bookings.id, f.booking.id));
  expect(await spend(delivered.token)).toMatchObject({ ok: false });
  await f.db
    .update(bookings)
    .set({ identityUnconfirmedAt: null })
    .where(eq(bookings.id, f.booking.id));
  await revokeBookingCapabilities(f.db, { shopId: f.shop.id, bookingId: f.booking.id });
  expect(await spend(delivered.token)).toMatchObject({ ok: false });
  expect((await readTripCredit(f.db, f.shop.id, f.diver.id, "usd")).balanceCents).toBe(10_000);
});

it("refuses a link revoked after it was read and before the seat was locked", async () => {
  const f = await tripCreditTestFixture(ctx.db, ctx.shop);
  await grantTripCredit(f.db, f.grant);
  const link = await issueBookingCapability(f.db, {
    shopId: f.shop.id,
    bookingId: f.booking.id,
    purpose: "readiness",
    delivered: true,
  });
  if (!link) throw new Error("missing delivered link");
  const transact = f.db.transaction.bind(f.db);
  const spending = vi.spyOn(f.db, "transaction").mockImplementationOnce(async (...work) => {
    await revokeBookingCapabilities(f.db, { shopId: f.shop.id, bookingId: f.booking.id });
    return transact(...work);
  });
  expect(
    await redeemOwnTripCredit(f.db, {
      token: link.token,
      attemptId: randomUUID(),
      expectedFareCents: 10_000,
      currency: "usd",
    }),
  ).toEqual({ ok: false, reason: "not_authorized" });
  expect(spending).toHaveBeenCalled();
  spending.mockRestore();
  expect((await readTripCredit(f.db, f.shop.id, f.diver.id, "usd")).balanceCents).toBe(10_000);
});

it("holds every link of the seat while it spends credit through one of them", async () => {
  const f = await tripCreditTestFixture(await unseededTestDb());
  await grantTripCredit(f.db, f.grant);
  const link = await issueBookingCapability(f.db, {
    shopId: f.shop.id,
    bookingId: f.booking.id,
    purpose: "readiness",
    delivered: true,
  });
  if (!link) throw new Error("missing delivered link");
  const log = countQueries(f.db);
  expect(
    await redeemOwnTripCredit(log.db, {
      token: link.token,
      attemptId: randomUUID(),
      currency: "usd",
      expectedFareCents: 10_000,
    }),
  ).toMatchObject({ ok: true });
  expect(log.statements).toContainEqual(
    expect.stringMatching(/from "booking_capabilities" .*"booking_id" = \$\d+\)+ for update$/),
  );
});
