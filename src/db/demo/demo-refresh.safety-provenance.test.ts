import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { captureDepartureBoatSafety } from "@/db/safety/boat-safety";
import {
  departureBoatSafetySnapshots,
  peopleWithRemoved,
  personRoles,
  shops,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema";
import { createBoat } from "@/features/crew-and-boats/boats/store";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { ensureDemoSailsToday } from "./demo-refresh";

const ctx = fileScopedShopContext();

it("rebinds known-unsailed safety provenance atomically when the demo moves a future departure", async () => {
  const { db } = ctx;
  const [shop] = await db
    .insert(shops)
    .values({ name: "Provenance Demo", slug: "provenance-demo", timezone: "UTC", isDemo: true })
    .returning();
  if (!shop) throw new Error("shop missing");
  const [owner] = await db
    .insert(peopleWithRemoved)
    .values({
      shopId: shop.id,
      fullName: "Demo Owner",
      email: "owner@provenance-demo.demo.invalid",
    })
    .returning({ id: peopleWithRemoved.id });
  if (!owner) throw new Error("owner missing");
  await db.insert(personRoles).values({ personId: owner.id, role: "owner" });
  await db.insert(userAccounts).values({
    personId: owner.id,
    email: "owner@provenance-demo.demo.invalid",
  });
  const boat = await createBoat(db, {
    shopId: shop.id,
    name: "Demo Provenance Hull",
    capacity: 12,
  });
  const startsAt = new Date(nowDate().getTime() + 24 * 3_600_000);
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId: shop.id,
      title: "Future demo",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * 3_600_000),
      capacity: 10,
      boatId: boat.id,
    })
    .returning();
  if (!trip) throw new Error("trip missing");
  expect(await captureDepartureBoatSafety(db, shop.id, trip.id)).toBe("captured");
  expect(await ensureDemoSailsToday(db, shop.id, "UTC")).toBe("moved");
  const [moved] = await db.select().from(tripsWithDeleted).where(eq(tripsWithDeleted.id, trip.id));
  expect(moved?.offlineMeetingGeneration).not.toBe(trip.offlineMeetingGeneration);
  const [snapshot] = await db
    .select()
    .from(departureBoatSafetySnapshots)
    .where(eq(departureBoatSafetySnapshots.tripId, trip.id));
  expect(snapshot?.departureStartsAt).toEqual(moved?.startsAt);
});
