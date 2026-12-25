import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import { loadBuddyContext } from "@/test/substrate-fixtures/db/buddy-teams-test-fixtures";
import { listTripBuddyTeamEvents } from "./buddy-team-reads";
import {
  addBuddyTeamMember,
  dissolveBuddyTeam,
  formBuddyTeam,
  removeBuddyTeamMember,
} from "./buddy-teams";

const ctx = fileScopedShopContext();
const diver = (bookingId: string) => ({ kind: "diver" as const, bookingId });

describe("the buddy team trail", () => {
  it("reads acts recorded in one instant back in the order they were written", async () => {
    const { db, shop, trip, a, b, c, staff } = await loadBuddyContext(ctx);
    const oneInstant = new Date(Date.UTC(2026, 6, 21, 12, 0));
    const base = {
      shopId: shop.id,
      tripId: trip.id,
      recordedByPersonId: staff.id,
      now: oneInstant,
    };
    const formed = await formBuddyTeam(db, {
      ...base,
      members: [diver(a.booking.id), diver(b.booking.id)],
    });
    if (!formed.ok) throw new Error("expected a team");
    const third = { teamId: formed.teamId, member: diver(c.booking.id) };
    for (let round = 0; round < 3; round += 1) {
      await addBuddyTeamMember(db, { ...base, ...third });
      await removeBuddyTeamMember(db, { ...base, ...third });
    }
    await dissolveBuddyTeam(db, { ...base, teamId: formed.teamId });

    const trail = await listTripBuddyTeamEvents(db, shop.id, trip.id);
    expect(trail.every((event) => event.occurredAt.getTime() === oneInstant.getTime())).toBe(true);
    expect(trail.map((event) => event.action)).toEqual([
      "formed",
      "member_added",
      "member_removed",
      "member_added",
      "member_removed",
      "member_added",
      "member_removed",
      "dissolved",
    ]);
  });
});
