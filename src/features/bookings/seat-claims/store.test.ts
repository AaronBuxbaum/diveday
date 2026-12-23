import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking, createBookingParty } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  bookings,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema/index";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { issueWaiverRequest, recordWaiverTemplate } from "@/db/waivers/waivers";
import { nowMs } from "@/lib/time/clock";
import { DEFAULT_WAIVER_BODY, WAIVER_SIGNATURE_VALIDITY_MS } from "@/lib/waivers/waivers";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import {
  claimPartySeat,
  getClaimPageData,
  issuePartySeatClaims,
  partySeatsKeptAfterLeadCancel,
} from "./store";

const ctx = fileScopedShopContext();

async function seededContext() {
  const { db, shop } = ctx;
  const tripRows = await upcomingTripsWithCounts(db, shop.id);
  const open = tripRows.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
  if (!open) throw new Error("expected seeded trip missing");
  return { db, shop, open };
}

/** A party of three: the organizer plus two seats typed by the organizer. */
async function bookParty(db: AppDb, shopId: string, tripId: string) {
  const outcome = await createBookingParty(db, [
    {
      actor: "public",
      shopId,
      tripId,
      fullName: "Orla Organizer",
      email: "orla@example.com",
      phone: "+1-305-555-0100",
    },
    { actor: "public", shopId, tripId, fullName: "Milo Member" },
    { actor: "public", shopId, tripId, fullName: "Pia Member" },
  ]);
  if (!outcome.ok) throw new Error(`party booking failed: ${outcome.reason}`);
  const [lead, memberOne, memberTwo] = outcome.bookings;
  if (!lead || !memberOne || !memberTwo) throw new Error("party booking incomplete");
  return { lead, memberOne, memberTwo };
}

/** Mints one claim link for the given member seat, as the organizer surfaces do. */
async function claimTokenFor(db: AppDb, shopId: string, leadBookingId: string, bookingId: string) {
  const seats = await issuePartySeatClaims(db, { shopId, leadBookingId });
  const seat = seats.find((entry) => entry.bookingId === bookingId);
  if (!seat?.claim) throw new Error("expected a claim link for the member seat");
  return seat.claim.token;
}

describe("party linkage (createBookingParty)", () => {
  it("stamps every seat past the organizer's with the lead booking", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne, memberTwo } = await bookParty(db, shop.id, open.id);

    const rows = await db
      .select({ id: bookings.id, partyLeadBookingId: bookings.partyLeadBookingId })
      .from(bookings)
      .where(eq(bookings.tripId, open.id));
    const byId = new Map(rows.map((row) => [row.id, row.partyLeadBookingId]));
    expect(byId.get(lead.bookingId)).toBeNull();
    expect(byId.get(memberOne.bookingId)).toBe(lead.bookingId);
    expect(byId.get(memberTwo.bookingId)).toBe(lead.bookingId);
  });

  it("clears stale party linkage when a canceled seat is reactivated by a fresh booking", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);

    // Give the member seat a claimed identity with an email, cancel it, then
    // let that person book the same trip again on their own.
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    const claimed = await claimPartySeat(db, {
      token,
      fullName: "Milo Member",
      email: "milo@example.com",
    });
    expect(claimed).toMatchObject({ ok: true });
    await cancelBooking(db, shop.id, memberOne.bookingId);

    const rebooked = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Milo Member",
        email: "milo@example.com",
      },
    ]);
    expect(rebooked).toMatchObject({ ok: true });
    const [row] = await db
      .select()
      .from(bookings)
      .where(eq(bookings.id, memberOne.bookingId))
      .limit(1);
    // Same row reactivated — and its party life is over: not listed in the
    // old organizer's panel, not claimable by a link the organizer could mint.
    expect(row?.status).toBe("booked");
    expect(row?.partyLeadBookingId).toBeNull();
    expect(row?.claimedAt).toBeNull();
    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(seats.map((seat) => seat.bookingId)).not.toContain(memberOne.bookingId);
  });
});

describe("issuePartySeatClaims", () => {
  it("marks which seats a lead's cancel would take: unclaimed, booked, on the lead's departure (batch 6 item 10)", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne, memberTwo } = await bookParty(db, shop.id, open.id);
    await db
      .update(bookings)
      .set({ claimedAt: new Date(nowMs()) })
      .where(eq(bookings.id, memberTwo.bookingId));
    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    const goes = new Map(seats.map((seat) => [seat.bookingId, seat.cancelsWithLead]));
    expect(goes.get(memberOne.bookingId)).toBe(true);
    expect(goes.get(memberTwo.bookingId)).toBe(false);

    const kept = await partySeatsKeptAfterLeadCancel(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(kept).toEqual(expect.arrayContaining(["Milo Member", "Pia Member"]));
  });

  it("names as kept only the seats on the lead's own departure (batch 6 layer 2 review)", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne, memberTwo } = await bookParty(db, shop.id, open.id);
    const other = (await upcomingTripsWithCounts(db, shop.id)).find((t) => t.id !== open.id);
    if (!other) throw new Error("expected a second seeded trip");
    // Pia was moved to another departure: she keeps her seat, but not "on" the
    // lead's trip, which is what the cancelled page's sentence names.
    await db.update(bookings).set({ tripId: other.id }).where(eq(bookings.id, memberTwo.bookingId));
    await db
      .update(bookings)
      .set({ claimedAt: new Date(nowMs()) })
      .where(eq(bookings.id, memberOne.bookingId));

    const kept = await partySeatsKeptAfterLeadCancel(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(kept).toEqual(["Milo Member"]);
  });

  /**
   * **A held seat goes by the name it was booked under**. A party seat typed with somebody else's
   * email is matched to
   * that person's record and held; the organizer's /ready panel reads this
   * list, so printing the matched record's name told whoever typed the email
   * whose record it reached.
   */
  it("names a held seat as it was booked, never the matched person", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: new Date(nowMs()), identityBookedAs: "Milo Typed" })
      .where(eq(bookings.id, memberOne.bookingId));
    const [person] = await db
      .select({ id: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, memberOne.bookingId));
    await db
      .update(peopleWithRemoved)
      .set({ fullName: "Victim Matched-Record" })
      .where(eq(peopleWithRemoved.id, person?.id ?? ""));

    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    const held = seats.find((seat) => seat.bookingId === memberOne.bookingId);
    expect(held?.seatName).toBe("Milo Typed");
    expect(JSON.stringify(seats)).not.toContain("Victim");
    // And the claim page that seat's link opens says the same.
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    const page = await getClaimPageData(db, token);
    expect(page?.seatName).toBe("Milo Typed");
  });

  it("mints a claim link per unclaimed member seat and never one for the lead", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne, memberTwo } = await bookParty(db, shop.id, open.id);

    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(seats.map((seat) => seat.bookingId).sort()).toEqual(
      [memberOne.bookingId, memberTwo.bookingId].sort(),
    );
    for (const seat of seats) {
      expect(seat.claimed).toBe(false);
      expect(seat.claim?.token).toBeTruthy();
    }
  });

  /**
   * **The one party reader production reaches.** Every row
   * this query returns is one party, and `createBookingParty` writes the whole
   * party in a single transaction with `createBooking` stamping `nowDate()`
   * per seat at millisecond resolution — so two seats typed into one form
   * sharing a `created_at` is ordinary rather than unlucky. Under the frozen
   * test clock it is certain: all three seats below share one instant.
   *
   * The panel (`PartyClaimPanel`) renders this array in order, so the
   * organizer's list of who still has to claim was ordered by a
   * `defaultRandom()` uuid.
   *
   * The ids are forced and the **alphabetically-first seat is given the higher
   * uuid**, so the old `asc(bookings.id)` clause answers the exact opposite
   * every time rather than half the time.
   */
  it("orders a party's seats by the seat's name, not by whichever uuid sorted higher", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne, memberTwo } = await bookParty(db, shop.id, open.id);

    const [{ createdAt }] = await db
      .select({ createdAt: bookings.createdAt })
      .from(bookings)
      .where(eq(bookings.id, lead.bookingId))
      .limit(1);
    const [{ createdAt: memberCreatedAt }] = await db
      .select({ createdAt: bookings.createdAt })
      .from(bookings)
      .where(eq(bookings.id, memberOne.bookingId))
      .limit(1);
    // The premise this test rests on: the party's seats already tie, written
    // by the application clock rather than the column's `defaultNow()`.
    expect(memberCreatedAt).toEqual(createdAt);

    // "Milo Member" sorts before "Pia Member"; give Milo the higher uuid.
    const lower = "00000000-0000-4000-8000-000000000001";
    const higher = "00000000-0000-4000-8000-000000000002";
    await db.update(bookings).set({ id: lower }).where(eq(bookings.id, memberTwo.bookingId));
    await db.update(bookings).set({ id: higher }).where(eq(bookings.id, memberOne.bookingId));

    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(seats.map((seat) => seat.seatName)).toEqual(["Milo Member", "Pia Member"]);
  });

  it("reports whether each seat's own current waiver is signed", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne, memberTwo } = await bookParty(db, shop.id, open.id);

    const unsigned = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(unsigned.every((seat) => seat.waiverSigned)).toBe(false);

    for (const bookingId of [memberOne.bookingId, memberTwo.bookingId]) {
      const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId });
      if (!issued.ok) throw new Error("waiver setup failed");
      await db
        .update(waiverRecords)
        .set({
          status: "completed",
          signedName: "Party Member",
          signatureMethod: "typed_consent",
          signedAt: new Date(nowMs()),
          consentedAt: new Date(nowMs()),
          completedAt: new Date(nowMs()),
        })
        .where(eq(waiverRecords.bookingId, bookingId));
    }
    const signed = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(signed.every((seat) => seat.waiverSigned)).toBe(true);

    await db
      .update(waiverRecords)
      .set({ supersededAt: new Date(nowMs()) })
      .where(eq(waiverRecords.bookingId, memberOne.bookingId));
    const afterSuperseding = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(
      afterSuperseding.find((seat) => seat.bookingId === memberOne.bookingId)?.waiverSigned,
    ).toBe(false);
  });

  it("never reports a seat signed on a release that lapsed (D3)", async () => {
    // "Signed" on the organizer's panel is the sign-once question: a release
    // aged past its year, or signed against terms the shop has since changed,
    // is one the diver signs again (`isCompletedWaiverCurrent`).
    const { db, shop, open } = await seededContext();
    const { lead, memberOne, memberTwo } = await bookParty(db, shop.id, open.id);
    const longAgo = new Date(nowMs() - WAIVER_SIGNATURE_VALIDITY_MS - 60_000);
    for (const [bookingId, signedAt] of [
      [memberOne.bookingId, longAgo],
      [memberTwo.bookingId, new Date(nowMs())],
    ] as const) {
      const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId });
      if (!issued.ok) throw new Error("waiver setup failed");
      await db
        .update(waiverRecords)
        .set({
          status: "completed",
          signedName: "Party Member",
          signatureMethod: "typed_consent",
          signedAt,
          consentedAt: signedAt,
          completedAt: signedAt,
        })
        .where(eq(waiverRecords.bookingId, bookingId));
    }
    const seatSigned = async (bookingId: string) =>
      (await issuePartySeatClaims(db, { shopId: shop.id, leadBookingId: lead.bookingId })).find(
        (seat) => seat.bookingId === bookingId,
      )?.waiverSigned;
    expect(await seatSigned(memberOne.bookingId)).toBe(false);
    expect(await seatSigned(memberTwo.bookingId)).toBe(true);

    const terms = await recordWaiverTemplate(db, {
      shopId: shop.id,
      body: `${DEFAULT_WAIVER_BODY}\n\nRevised terms.`,
      material: true,
    });
    expect(terms.versioned).toBe(true);
    expect(await seatSigned(memberTwo.bookingId)).toBe(false);
  });

  it("stops minting once the trip has departed but keeps reporting claim status", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    await claimPartySeat(db, { token, fullName: "Milo Member", email: "milo@example.com" });

    await db
      .update(tripsWithDeleted)
      .set({
        startsAt: new Date(nowMs() - 2 * 60 * 60 * 1000),
        endsAt: new Date(nowMs() - 60 * 60 * 1000),
      })
      .where(eq(tripsWithDeleted.id, open.id));
    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(seats.every((seat) => seat.claim === null)).toBe(true);
    expect(seats.find((seat) => seat.bookingId === memberOne.bookingId)?.claimed).toBe(true);
  });

  it("mints nothing once the shop calls the departure off", async () => {
    const { db, shop, open } = await seededContext();
    const { lead } = await bookParty(db, shop.id, open.id);
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, open.id));

    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(seats.length).toBeGreaterThan(0);
    expect(seats.every((seat) => seat.claim === null)).toBe(true);
  });

  it("walks nothing for a lead booking id presented against the wrong shop", async () => {
    const { db, shop, open } = await seededContext();
    const { lead } = await bookParty(db, shop.id, open.id);
    const [other] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-shop", timezone: "UTC" })
      .returning();
    if (!other) throw new Error("shop setup failed");
    expect(
      await issuePartySeatClaims(db, { shopId: other.id, leadBookingId: lead.bookingId }),
    ).toEqual([]);
  });
});
