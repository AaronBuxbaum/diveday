import { expect, it } from "vitest";
import { countingShopContext } from "@/test/query-count";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { issueWaiverRequest } from "./waivers-requests";

it("reads a diver's open referrals for a release with no seat, and never for a seat's own", async () => {
  const log = await countingShopContext();
  const { uncounted, shop } = log;
  const trip = await insertTrip(uncounted, shop.id);
  const diver = await insertPerson(uncounted, shop.id);
  const seat = await insertBooking(uncounted, {
    shopId: shop.id,
    tripId: trip.id,
    personId: diver.id,
  });
  const referralReads = async (release: { bookingId: string } | { personId: string }) => {
    log.reset();
    expect(await issueWaiverRequest(log.db, { shopId: shop.id, ...release })).toMatchObject({
      ok: true,
    });
    return log.statements.filter((sql) =>
      /from "waiver_records" left join "bookings".* for update of "waiver_records"/.test(sql),
    );
  };
  expect(await referralReads({ bookingId: seat.id })).toEqual([]);
  expect(await referralReads({ personId: diver.id })).toHaveLength(1);
});
