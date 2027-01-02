// @vitest-environment node
import { expect, it } from "vitest";
import { listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { trackEvent } from "@/test/fake-analytics";
import { insertTrip } from "@/test/rows";
import { type SeatPartyMember, seatDiver, seatParty } from "./seat-diver";

const ctx = fileScopedShopContext();

async function desk() {
  const { db, shop } = ctx;
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("seeded staff missing");
  const trip = await insertTrip(db, shop.id, { capacity: 2 });
  return {
    shopId: shop.id,
    tripId: trip.id,
    actorPersonId: staff.person.id,
    entry: "roster",
    refusals: "specific",
  } as const;
}

const member = (fullName: string): SeatPartyMember => ({
  fullName,
  minor: false,
  participantType: "diver",
});
const full = { name: "booking_blocked", source: "staff", reason: "trip_full" };

it("counts one seat sold at the desk, and one refused", async () => {
  const at = await desk();
  const seat = (fullName: string) =>
    seatDiver(ctx.db, { ...at, diver: { fullName }, participantType: "diver" });
  await seat("Wren Alder");
  expect(trackEvent.mock.calls).toEqual([
    [{ name: "booking_completed", source: "staff", partySize: 1 }],
  ]);
  await seat("Ines Marlow");
  trackEvent.mockClear();
  await seat("Tobias Reef");
  expect(trackEvent.mock.calls).toEqual([[full]]);
});

it("counts a party once, by its size, and once when it does not fit", async () => {
  const at = await desk();
  await seatParty(ctx.db, { ...at, members: [member("Wren Alder"), member("Ines Marlow")] });
  expect(trackEvent.mock.calls).toEqual([
    [{ name: "booking_completed", source: "staff", partySize: 2 }],
  ]);
  trackEvent.mockClear();
  await seatParty(ctx.db, { ...at, members: [member("Tobias Reef")] });
  expect(trackEvent.mock.calls).toEqual([[full]]);
});
