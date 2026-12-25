import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import "@/test/fake-analytics";
import { moveBooking } from "@/db/bookings/bookings";
import type { DbExecutor } from "@/db/client";
import { getBookingPayment } from "@/db/money/payments";
import { fakeCheckout, type RefundCall } from "@/db/money/refunds.test-support";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { bookings } from "@/db/schema";
import { DAY_MS, nowMs } from "@/lib/time/clock";
import { appDb } from "@/test/app-db";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { setBookingPayment } from "@/test/seat-payment";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { removeBookingAction } from "./roster-seating-actions";

/**
 * Two desks, one diver: one presses Remove on the reef boat while the other moves the same diver to
 * the wreck. The move commits while the removal waits for the reef's lock, so the removal removes
 * nobody. The hook below runs the real move at that wait, between `lockSeat`'s two reads.
 */

const ctx = fileScopedShopContext();
const refunds: RefundCall[] = [];
let whileWaitingForTheLock: ((tx: DbExecutor) => Promise<unknown>) | undefined;

vi.mock("@/db/platform/lock-bounds", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/platform/lock-bounds")>();
  return {
    ...actual,
    boundLockWaits: async (tx: DbExecutor) => {
      const meanwhile = whileWaitingForTheLock;
      whileWaitingForTheLock = undefined;
      await meanwhile?.(tx);
      await actual.boundLockWaits(tx);
    },
  };
});
vi.mock("@/db/money/stripe-providers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/money/stripe-providers")>()),
  checkoutProviderFromEnvironment: () =>
    fakeCheckout({ status: "refunded", refundId: "re_moved" }, refunds),
}));

it("neither refunds nor reports canceled a diver who was moved while Remove waited", async () => {
  const { db, shop } = ctx;
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(owner);
  await upsertShopStripeAccount(db, shop.id, "acct_test");
  await setShopStripeAccountStatus(db, "acct_test", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const boat = (title: string) =>
    insertTrip(db, shop.id, {
      title,
      startsAt: new Date(nowMs() + 7 * DAY_MS),
      cancellationWindowHours: 48,
    });
  const reef = await boat("Reef");
  const wreck = await boat("Wreck");
  const diver = await insertPerson(db, shop.id, { fullName: "Ana Paid" });
  const seat = await insertBooking(db, { shopId: shop.id, tripId: reef.id, personId: diver.id });
  await setBookingPayment(db, {
    shopId: shop.id,
    bookingId: seat.id,
    status: "paid",
    amountCents: 12_000,
    currency: "usd",
    provider: "stripe",
    providerRef: "cs_ana",
  });
  let moved: unknown;
  whileWaitingForTheLock = async (tx) => {
    moved = await moveBooking(appDb(tx), {
      shopId: shop.id,
      fromTripId: reef.id,
      toTripId: wreck.id,
      bookingId: seat.id,
    });
  };
  const form = new FormData();
  form.set("bookingId", seat.id);

  const to = await redirectedTo(() => removeBookingAction(reef.id, form));

  expect(moved).toMatchObject({ ok: true });
  const [after] = await db.select().from(bookings).where(eq(bookings.id, seat.id));
  expect(after).toMatchObject({ status: "booked", tripId: wreck.id });
  expect.soft(refunds).toEqual([]);
  expect.soft((await getBookingPayment(db, shop.id, seat.id))?.status).toBe("paid");
  expect.soft(after?.cancellationRefundOwedAt).toBeNull();
  expect.soft(to).not.toContain("notice=booking-removed");
});
