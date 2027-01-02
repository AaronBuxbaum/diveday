import { expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { manifestOpenOn } from "@/test/open-manifest";
import { insertTrip } from "@/test/rows";
import { moveParty, moveSeat } from "./seat-diver";

const ctx = fileScopedShopContext();

it.each(["a seat", "a party"])("tells both boats' open manifests when %s moves", async (what) => {
  const { db, shop } = ctx;
  const [from, to] = [await insertTrip(db, shop.id), await insertTrip(db, shop.id)];
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("seeded staff missing");
  const party = await createBookingParty(
    db,
    ["Wren Alder", "Ash Alder"].map((fullName) => ({
      actor: "staff" as const,
      shopId: shop.id,
      tripId: from.id,
      fullName,
      email: `${fullName.replace(" ", ".")}@example.com`,
    })),
  );
  if (!party.ok) throw new Error(`setup party failed: ${party.reason}`);
  const [lead, follower] = party.bookings;
  if (!follower) throw new Error("expected two seats");
  const left = await manifestOpenOn(db, shop.id, from.id);
  const joined = await manifestOpenOn(db, shop.id, to.id);
  const move = {
    shopId: shop.id,
    fromTripId: from.id,
    toTripId: to.id,
    actorPersonId: staff.person.id,
  };
  const moved =
    what === "a seat"
      ? await moveSeat(db, { ...move, bookingId: follower.bookingId })
      : await moveParty(db, { ...move, leadBookingId: lead.bookingId });
  expect(moved).toMatchObject({ ok: true });
  expect(await left.refreshes()).toBe(1);
  expect(await joined.refreshes()).toBe(1);
});
