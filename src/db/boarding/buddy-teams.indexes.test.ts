import { describe, expect, it } from "vitest";
import { seededShopContext } from "@/test/db";
import { loadBuddyContext } from "@/test/substrate-fixtures/db/buddy-teams-test-fixtures";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { formBuddyTeam } from "./buddy-teams";
import { diver } from "./buddy-teams.test-support";

const SEAT = "buddy_team_members_booking_unique";
const OTHER = "buddy_team_members_pkey";

describe("formBuddyTeam and the indexes on members", () => {
  it("words only a seat already teamed", async () => {
    const { db, shop, trip, a, b, staff } = await loadBuddyContext(await seededShopContext());
    const form = () =>
      formBuddyTeam(db, {
        shopId: shop.id,
        tripId: trip.id,
        members: [diver(a.booking.id), diver(b.booking.id)],
        recordedByPersonId: staff.id,
      });
    await expect(whileViolating(db, "buddy_team_members", OTHER, form)).rejects.toMatchObject(
      thrownViolation(OTHER),
    );
    expect(await whileViolating(db, "buddy_team_members", SEAT, form)).toEqual({
      ok: false,
      reason: "already_teamed",
    });
  });
});
