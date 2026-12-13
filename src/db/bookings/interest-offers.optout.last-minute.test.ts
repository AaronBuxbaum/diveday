import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Notification } from "@/lib/messages/notifications/kinds";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakePromotions } from "@/test/fakes";
import { ana, openWater } from "./interest-offers.optout.test-support";

const ctx = fileScopedShopContext();

vi.mock("@/db/messages/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/messages/notifications")>();
  return { ...actual, sendNotification: vi.fn() };
});

vi.mock("@/lib/messages/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/messages/notifications")>();
  return { ...actual, publicAppUrl: () => "https://dive.day" };
});

const { sendNotification } = await import("@/db/messages/notifications");

const { offerSeats } = await import("./interest-offers");

const { askAnytime, unsubscribeAnytimeInterestByToken } = await import("./interests");
const { optOutPersonFromCourtesyEmailByToken, resolveCourtesyEmailUnsubscribeToken } = await import(
  "@/db/messages/courtesy-email"
);

const { interests, peopleWithRemoved } = await import("@/db/schema");

const { setShopStripeAccountStatus, upsertShopStripeAccount } = await import(
  "@/db/money/stripe-accounts"
);

const { upcomingTripsWithCounts } = await import("@/db/trips/trips-queries.test-support");

async function context() {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (row) => row.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!trip) throw new Error("expected seeded trip missing");
  await upsertShopStripeAccount(db, shop.id, "acct_optout_test");
  await setShopStripeAccountStatus(db, "acct_optout_test", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  return { db, shop, trip };
}

function offered(): Notification[] {
  return vi.mocked(sendNotification).mock.calls.map((call) => call[1]);
}

function tokenOf(mail: Notification | undefined): string {
  if (mail?.kind !== "seat_offer_commercial") throw new Error("expected a commercial offer");
  return mail.unsubscribeUrl.split("/unsubscribe/")[1] ?? "";
}

/** Moves a row's last email out of the 24-hour window, as a day passing would. */
async function aDayLater(db: (typeof ctx)["db"], interestId: string) {
  const longAgo = new Date(nowDate().getTime() - 25 * HOUR_MS);
  await db
    .update(interests)
    .set({ emailedAt: longAgo, offeredAt: longAgo })
    .where(eq(interests.id, interestId));
}

beforeEach(() => {
  vi.mocked(sendNotification).mockReset();
  vi.mocked(sendNotification).mockResolvedValue({ status: "sent", providerMessageId: "m-1" });
});

describe("an unsubscribe from the last-minute list", () => {
  it("stops a later offer on the departure row that list's deal made", async () => {
    const { db, shop, trip } = await context();
    const joined = await askAnytime(db, { shopId: shop.id, ...ana, declaration: openWater });
    const deal = await offerSeats(
      db,
      {
        shopId: shop.id,
        shopSlug: shop.slug,
        tripId: trip.id,
        interestIds: [joined.interestId],
        discount: { percent: 20 },
      },
      undefined,
      fakePromotions(),
    );
    expect(deal.results).toEqual([{ interestId: joined.interestId, delivery: "sent" }]);
    expect(
      await unsubscribeAnytimeInterestByToken(db, { token: tokenOf(offered()[0]) }),
    ).not.toBeNull();
    const [child] = await db
      .select()
      .from(interests)
      .where(and(eq(interests.parentInterestId, joined.interestId), eq(interests.tripId, trip.id)));
    if (!child) throw new Error("setup: departure row missing");
    await aDayLater(db, child.id);
    vi.mocked(sendNotification).mockClear();

    const later = await offerSeats(db, {
      shopId: shop.id,
      shopSlug: shop.slug,
      tripId: trip.id,
      interestIds: [child.id],
    });

    expect(later.results).toEqual([{ interestId: child.id, delivery: "opted_out" }]);
    expect(offered()).toEqual([]);
  });

  it("does not point a diver's own wait-list row at the list, and its way out works", async () => {
    const { db, shop, trip } = await context();
    const joined = await askAnytime(db, { shopId: shop.id, ...ana, declaration: openWater });
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.email, ana.email));
    if (!person) throw new Error("setup: person missing");
    const [own] = await db
      .insert(interests)
      .values({
        shopId: shop.id,
        scope: "departure",
        askedBy: "diver",
        tripId: trip.id,
        personId: person.id,
        partySize: 1,
      })
      .returning();
    if (!own) throw new Error("setup: wait-list row missing");

    await offerSeats(
      db,
      {
        shopId: shop.id,
        shopSlug: shop.slug,
        tripId: trip.id,
        interestIds: [joined.interestId],
        discount: { percent: 20 },
      },
      undefined,
      fakePromotions(),
    );

    const [after] = await db.select().from(interests).where(eq(interests.id, own.id));
    expect(after?.parentInterestId).toBeNull();
    // The deal went out on her own row, so its link is her own way out of
    // commercial mail, and using it stops the next offer on that row.
    const token = tokenOf(offered()[0]);
    expect(await resolveCourtesyEmailUnsubscribeToken(db, token)).toMatchObject({
      personId: person.id,
    });
    await optOutPersonFromCourtesyEmailByToken(db, { token });
    await aDayLater(db, own.id);
    vi.mocked(sendNotification).mockClear();

    const later = await offerSeats(db, {
      shopId: shop.id,
      shopSlug: shop.slug,
      tripId: trip.id,
      interestIds: [own.id],
    });
    expect(later.results).toEqual([{ interestId: own.id, delivery: "opted_out" }]);
    expect(offered()).toEqual([]);
  });
});
