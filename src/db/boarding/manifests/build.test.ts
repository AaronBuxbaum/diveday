import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { bookings } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertCard, insertPerson, insertTrip } from "@/test/rows";
import { getTripManifest } from "./build";

const ctx = fileScopedShopContext();

async function seated() {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id);
  const person = await insertPerson(db, shop.id);
  const seat = await insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: person.id });
  const set = (values: Partial<typeof bookings.$inferInsert>) =>
    db.update(bookings).set(values).where(eq(bookings.id, seat.id));
  const row = async () => {
    const [diver] = (await getTripManifest(db, shop.id, trip.id))?.divers ?? [];
    if (!diver) throw new Error("the diver is not on the manifest");
    return diver;
  };
  return { db, shop, trip, person, set, row };
}

it("has no manifest for a trip this shop does not have", async () => {
  const { db, shop, trip } = await seated();
  const nobody = "00000000-0000-4000-8000-000000000001";
  expect(await getTripManifest(db, shop.id, nobody)).toBeNull();
  expect(await getTripManifest(db, nobody, trip.id)).toBeNull();
});

it("puts nitrox beside a diver only when they asked for it and hold the card", async () => {
  const { db, shop, person, set, row } = await seated();
  await set({ wantsNitrox: true });
  expect((await row()).nitroxRequested).toBe(false);
  await insertCard(db, {
    shopId: shop.id,
    personId: person.id,
    kind: "nitrox",
    status: "verified",
    reviewedAt: nowDate(),
    reviewedByPersonId: person.id,
  });
  expect((await row()).nitroxRequested).toBe(true);
  await set({ wantsNitrox: false });
  expect((await row()).nitroxRequested).toBe(false);
});

it("shows who to call for a diver not yet confirmed, when the desk took a contact", async () => {
  const { set, row } = await seated();
  expect((await row()).identityClaim).toBeUndefined();
  await set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Sam Desk" });
  expect((await row()).identityClaim).toEqual({ bookedAs: "Sam Desk", heldEmergencyContact: null });
  await set({ heldEmergencyContactName: "Kim Desk", heldEmergencyContactPhone: "+13055550111" });
  expect((await row()).identityClaim).toEqual({
    bookedAs: "Sam Desk",
    heldEmergencyContact: { name: "Kim Desk", phone: "+13055550111" },
  });
});
