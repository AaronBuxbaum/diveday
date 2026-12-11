import { inArray } from "drizzle-orm";
import { expect, it } from "vitest";
import { activityEventsAllAudiences } from "@/db/schema";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { anonymizeDiver } from "@/features/records/anonymize";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

it("redacts what hung off the erased diver's seat, deletes the desk's note on it, and leaves another seat's lines", async () => {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find((candidate) =>
    candidate.title.startsWith("Two-Tank Reef — Molasses"),
  );
  const [erased, other] = trip ? await getTripRoster(db, shop.id, trip.id) : [];
  const owner = (await listStaff(db, shop.id)).find((entry) => entry.roles.includes("owner"));
  if (!trip || !erased || !other || !owner) throw new Error("erasure fixture missing");
  const onSeat = (bookingId: string) => ({
    shopId: shop.id,
    tripId: trip.id,
    bookingId,
    actorPersonId: owner.person.id,
  });
  const rows = await db
    .insert(activityEventsAllAudiences)
    .values([
      {
        ...onSeat(erased.booking.id),
        code: "booking_no_show",
        params: { actor: "Owner", diver: "Seat Diver" },
      },
      { ...onSeat(erased.booking.id), code: "desk_gear_changed", params: {} },
      {
        ...onSeat(other.booking.id),
        code: "booking_no_show",
        params: { actor: "Owner", diver: "Another Diver" },
      },
    ])
    .returning({
      id: activityEventsAllAudiences.id,
      bookingId: activityEventsAllAudiences.bookingId,
    });
  const [seatLine, deskLine, otherLine] = rows;
  if (!seatLine || !deskLine || !otherLine) throw new Error("activity lines missing");
  expect(
    await anonymizeDiver(db, {
      shopId: shop.id,
      personId: erased.booking.personId,
      actorPersonId: owner.person.id,
    }),
  ).toMatchObject({ ok: true });
  const after = await db
    .select({
      id: activityEventsAllAudiences.id,
      code: activityEventsAllAudiences.code,
      params: activityEventsAllAudiences.params,
    })
    .from(activityEventsAllAudiences)
    .where(inArray(activityEventsAllAudiences.id, [seatLine.id, deskLine.id, otherLine.id]));
  expect(after.find((line) => line.id === seatLine.id)).toMatchObject({
    code: "redacted",
    params: {},
  });
  expect(after.find((line) => line.id === deskLine.id)).toBeUndefined();
  expect(after.find((line) => line.id === otherLine.id)).toMatchObject({
    code: "booking_no_show",
    params: { diver: "Another Diver" },
  });
});
