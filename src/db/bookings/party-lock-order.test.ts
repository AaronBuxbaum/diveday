import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { mintBookingCapabilities } from "@/db/bookings/booking-capability-batch";
import { bookings } from "@/db/schema";
import { claimPartySeat } from "@/features/bookings/seat-claims/store";
import { nowDate } from "@/lib/time/clock";
import { countQueries } from "@/test/query-count";
import { partyOn, seatLocks, twoBoats } from "./party-lock-order.test-support";

describe("a claim beside its party", () => {
  it("a claim locks the lead with the seat, in id order", async () => {
    const { db, shopId, reef } = await twoBoats();
    const party = await partyOn(db, shopId, reef.id);
    const link = await issueBookingCapability(db, {
      shopId,
      bookingId: party.member,
      purpose: "claim",
    });
    if (!link) throw new Error("claim link missing");
    const log = countQueries(db);
    const claimed = await claimPartySeat(log.db, {
      token: link.token,
      fullName: "Lock Claimant",
      email: "lock-claimant@example.com",
    });
    expect(claimed.ok).toBe(true);
    expect(seatLocks(log.statements)[0]).toMatch(
      /"bookings"\."id" in \(\$2, \$3\)\)\) order by "bookings"\."id" asc for update/,
    );
  });
});

describe("a seat's link and its messages, beside a seat writer", () => {
  const holdsNeither = (statements: readonly string[]) => {
    const locking = statements.filter((sql) => / for (no key )?update/.test(sql));
    expect(locking.length).toBeGreaterThan(0);
    expect(locking.filter((sql) => /trips[^,]* for update$/.test(sql))).toEqual([]);
    expect(locking.filter((sql) => / for update of "people"/.test(sql))).toEqual([]);
    expect(locking.filter((sql) => /join "trips"/.test(sql) && / for update$/.test(sql))).toEqual(
      [],
    );
  };

  it("issues one link without locking the departure, or the person against a trail line", async () => {
    const { db, shopId, reef } = await twoBoats();
    const party = await partyOn(db, shopId, reef.id);
    const log = countQueries(db);
    expect(
      await issueBookingCapability(log.db, { shopId, bookingId: party.member, purpose: "claim" }),
    ).not.toBeNull();
    holdsNeither(log.statements);
  });

  it("mints a party's links the same way", async () => {
    const { db, shopId, reef } = await twoBoats();
    const party = await partyOn(db, shopId, reef.id);
    const log = countQueries(db);
    const minted = await mintBookingCapabilities(log.db, {
      shopId,
      seats: [{ bookingId: party.member, tripEndsAt: reef.endsAt }],
      purpose: "claim",
      now: nowDate(),
    });
    expect(minted.size).toBe(1);
    holdsNeither(log.statements);
  });

  it("sends to a seat without holding the person against a trail line", async () => {
    const { db, shopId, reef } = await twoBoats();
    const party = await partyOn(db, shopId, reef.id);
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, party.lead));
    const log = countQueries(db);
    const sent = await withErasureCoordinatedBookingSend(
      log.db,
      { shopId, bookingId: party.lead, expectedPersonId: seat?.personId ?? null },
      async () => "sent",
    );
    expect(sent).toBe("sent");
    holdsNeither(log.statements);
  });
});
