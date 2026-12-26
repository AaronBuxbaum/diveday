import { describe, expect, it } from "vitest";
import {
  partyOn,
  seatLocks,
  twoBoats,
  WHOLE_PARTY,
} from "@/db/bookings/party-lock-order.test-support";
import { countQueries } from "@/test/query-count";
import { moveParty } from "./move";

describe("a party move", () => {
  it("a party move locks the whole party in id order first", async () => {
    const { db, shopId, reef, wreck } = await twoBoats();
    const party = await partyOn(db, shopId, reef.id);
    const log = countQueries(db);
    const moved = await moveParty(log.db, {
      shopId,
      fromTripId: reef.id,
      toTripId: wreck.id,
      leadBookingId: party.lead,
    });
    expect(moved.ok).toBe(true);
    expect(seatLocks(log.statements)[0]).toMatch(WHOLE_PARTY);
  });
});
