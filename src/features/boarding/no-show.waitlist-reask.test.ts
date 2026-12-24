import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { deliverSeatOffer } from "@/db/bookings/interest-offers";
import { askForDeparture, askForDepartureAsKnownDiver } from "@/db/bookings/interests";
import { interests } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { noShowSalvage } from "./no-show";

const ctx = fileScopedShopContext();
const visitor = { fullName: "Nora Quinn", email: "nora@example.com", phone: "+1-305-555-0199" };

async function invitedOnceThenMissedTheSeat() {
  const { db, shop } = ctx;
  const fullTrip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (trip) => trip.title === "Wreck Trip — Spiegel Grove",
  );
  if (!fullTrip) throw new Error("seeded full trip missing");
  const [seat] = await getTripRoster(db, shop.id, fullTrip.id);
  if (!seat) throw new Error("seeded seat missing");
  const joined = await askForDeparture(db, { shopId: shop.id, tripId: fullTrip.id, ...visitor });
  if (!joined.ok) throw new Error(`join failed: ${joined.reason}`);
  await deliverSeatOffer(db, {
    shopId: shop.id,
    shopSlug: shop.slug,
    tripId: fullTrip.id,
    interestId: joined.interestId,
  });
  const waitingNow = async () =>
    (
      await noShowSalvage(db, {
        shopId: shop.id,
        tripId: fullTrip.id,
        personIds: [seat.person.id],
      })
    ).get(seat.person.id);
  return { db, shop, fullTrip, joined, waitingNow };
}

describe("a diver invited once who joins the full boat's wait list again", () => {
  it("is counted as waiting when a seat comes free", async () => {
    const { db, shop, fullTrip, waitingNow } = await invitedOnceThenMissedTheSeat();
    expect(await waitingNow()).not.toMatchObject({ kind: "waitlist" });
    expect(
      await askForDeparture(db, { shopId: shop.id, tripId: fullTrip.id, ...visitor }),
    ).toMatchObject({ ok: false, reason: "already_waitlisted" });
    expect(await waitingNow()).toMatchObject({ kind: "waitlist", count: 1 });
  });

  it("is counted as waiting when the desk puts them back on the list", async () => {
    const { db, shop, fullTrip, joined, waitingNow } = await invitedOnceThenMissedTheSeat();
    const [row] = await db.select().from(interests).where(eq(interests.id, joined.interestId));
    if (!row?.personId) throw new Error("interest missing");
    expect(
      await askForDepartureAsKnownDiver(db, {
        shopId: shop.id,
        tripId: fullTrip.id,
        personId: row.personId,
      }),
    ).toMatchObject({ ok: false, reason: "already_waitlisted" });
    expect(await waitingNow()).toMatchObject({ kind: "waitlist", count: 1 });
  });
});
