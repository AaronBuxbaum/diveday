import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { sendDueCrewNotices } from "@/db/crew-and-boats/crew-notices";
import { shops } from "@/db/schema/index";
import { setTripStatus } from "@/db/trips/trips";
import { changeTripCrew, setTripCrew } from "@/db/trips/trips-crew";
import { listStaff } from "@/db/trips/trips-crew-reads";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { CREW_NOTICE_SETTLE_MS } from "@/lib/crew-and-boats/crew-notices";
import type { NotificationProvider } from "@/lib/messages/notifications";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { getTripOverview } from "./trip-overview";

const ctx = fileScopedShopContext();
const refuses: NotificationProvider = {
  async send() {
    return { status: "failed", errorCode: "bounced", retryable: false };
  },
};
const accepts: NotificationProvider = {
  async send() {
    return { status: "sent", providerMessageId: "msg_review" };
  },
};

it("names the mate who was never told the boat is called off", async () => {
  const { db, shop } = ctx;
  await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
  const trips = await upcomingTripsWithCounts(db, shop.id, nowDate());
  const trip = trips.find(
    (entry) => entry.startsAt.getTime() > nowMs() + 2 * CREW_NOTICE_SETTLE_MS,
  );
  const staff = await listStaff(db, shop.id);
  const owner = staff.find((entry) => entry.roles.includes("owner"));
  const mate = staff.find((entry) => entry.roles.includes("divemaster"));
  if (!trip || !owner || !mate) throw new Error("seeded departure, owner or mate missing");
  const actor = { actorPersonId: owner.person.id };
  await setTripCrew(db, shop.id, trip.id, [], actor);
  await changeTripCrew(
    db,
    shop.id,
    trip.id,
    { operation: "assign", personId: mate.person.id },
    actor,
  );
  const settled = new Date(nowMs() + CREW_NOTICE_SETTLE_MS + 1);
  await sendDueCrewNotices(db, { now: settled, provider: accepts, origin: "https://x.test" });
  await setTripStatus(db, { shopId: shop.id, tripId: trip.id, status: "cancelled", ...actor });
  const pass = await sendDueCrewNotices(db, {
    now: settled,
    provider: refuses,
    origin: "https://x.test",
  });
  expect(pass.failed).toBeGreaterThan(0);

  const overview = await getTripOverview(db, {
    shop,
    tripId: trip.id,
    actorPersonId: owner.person.id,
  });
  expect(overview?.cancelled).toBe(true);
  expect(overview?.crew.crewIds).toEqual([mate.person.id]);
  expect(overview?.crew.emailFailedPersonIds).toEqual([mate.person.id]);
});
