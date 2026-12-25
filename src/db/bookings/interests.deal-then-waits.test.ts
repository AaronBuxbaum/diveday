import { and, eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { interests } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { listTripLastMinutePromoRecipients } from "@/features/money/trip-promos";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail, fakePromotions } from "@/test/fakes";

vi.mock("@/lib/messages/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/messages/notifications")>();
  return { ...actual, publicAppUrl: () => "https://dive.day" };
});

const { setShopStripeAccountStatus, upsertShopStripeAccount } = await import(
  "@/db/money/stripe-accounts"
);
const { tripsWithDeleted } = await import("@/db/schema");
const { createBooking } = await import("./bookings");
const { offerSeats } = await import("./interest-offers");
const { askForDeparture } = await import("./interests");
const { askAnytime } = await import("./interest-anytime");

const ctx = fileScopedShopContext();
const ana = { fullName: "Ana Reyes", email: "ana@example.com" };

it("still names a diver the deal went to after they join that boat's wait list", async () => {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (row) => row.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!trip) throw new Error("seeded trip missing");
  await upsertShopStripeAccount(db, shop.id, "acct_deal_waits");
  await setShopStripeAccountStatus(db, "acct_deal_waits", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const asked = await askAnytime(db, {
    shopId: shop.id,
    ...ana,
    declaration: { level: "open_water", noCertification: false, nitrox: false },
  });
  const deal = await offerSeats(
    db,
    {
      shopId: shop.id,
      shopSlug: shop.slug,
      tripId: trip.id,
      interestIds: [asked.interestId],
      discount: { percent: 20 },
    },
    fakeEmail().provider,
    fakePromotions(),
  );
  expect(deal.results).toEqual([{ interestId: asked.interestId, delivery: "sent" }]);
  const names = async () =>
    (await listTripLastMinutePromoRecipients(db, shop.id, trip.id)).map((row) => row.fullName);
  expect(await names()).toEqual(["Ana Reyes"]);
  const last = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Last Seat",
    email: "last.seat@example.com",
  });
  expect(last.ok).toBe(true);
  await db
    .update(tripsWithDeleted)
    .set({ capacity: trip.booked + 1 })
    .where(eq(tripsWithDeleted.id, trip.id));
  expect(await askForDeparture(db, { shopId: shop.id, tripId: trip.id, ...ana })).toMatchObject({
    reason: "already_waitlisted",
  });
  const [row] = await db
    .select()
    .from(interests)
    .where(and(eq(interests.tripId, trip.id), eq(interests.parentInterestId, asked.interestId)));
  expect(row?.promoId).not.toBeNull();
  expect(await names()).toEqual(["Ana Reyes"]);
});
