import { describe, expect, it } from "vitest";
import {
  partyOn,
  seatLocks,
  twoBoats,
  WHOLE_PARTY,
} from "@/db/bookings/party-lock-order.test-support";
import { countQueries } from "@/test/query-count";
import { selfCancelBooking } from "./cancel";

describe("a lead's cancel", () => {
  it("a lead's cancel locks the whole party in id order first", async () => {
    const { db, shopId, reef } = await twoBoats();
    const party = await partyOn(db, shopId, reef.id);
    const log = countQueries(db);
    const outcome = await selfCancelBooking(log.db, {
      shopId,
      bookingId: party.lead,
      withUnclaimedParty: true,
    });
    expect(outcome.ok).toBe(true);
    expect(seatLocks(log.statements)[0]).toMatch(WHOLE_PARTY);
  });

  it("locks only the seat when the party is not leaving with it", async () => {
    const { db, shopId, reef } = await twoBoats();
    const party = await partyOn(db, shopId, reef.id);
    const log = countQueries(db);
    const outcome = await selfCancelBooking(log.db, { shopId, bookingId: party.lead });
    expect(outcome.ok).toBe(true);
    expect(seatLocks(log.statements)[0]).not.toMatch(WHOLE_PARTY);
  });
});
