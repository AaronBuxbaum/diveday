import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { cancelBooking, createBookingParty } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { mergeDiverRecords } from "@/db/people/diver-merge";
import {
  bookingCapabilities,
  bookings,
  peopleWithRemoved,
  personRoles,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema/index";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { getWaiverSignerOnFile } from "@/db/waivers/waiver-signing";
import { getWaiverForToken } from "@/db/waivers/waivers-completion";
import { createDiver } from "@/features/people/divers/store";
import { nowMs } from "@/lib/time/clock";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { diverSignatureFields } from "@/test/waiver-signature";
import {
  claimPartySeat,
  getClaimPageData,
  getClaimPageState,
  issuePartySeatClaims,
  openMinorSeatWaiver,
  partySeatWaiverKey,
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

/** The person a seat is booked to. */
async function personOfSeat(db: AppDb, bookingId: string): Promise<string> {
  const [seat] = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  if (!seat) throw new Error("seat missing");
  return seat.personId;
}

/** Mints one claim link for the given member seat, as the organizer surfaces do. */
async function claimTokenFor(db: AppDb, shopId: string, leadBookingId: string, bookingId: string) {
  const seats = await issuePartySeatClaims(db, { shopId, leadBookingId });
  const seat = seats.find((entry) => entry.bookingId === bookingId);
  if (!seat?.claim) throw new Error("expected a claim link for the member seat");
  return seat.claim.token;
}

/**
 * **The dead-link law's booking tier, on the claim link** (ADR
 * 20260827-first-light, decisions 3 and 4).
 *
 * The rule, not the pixels: a claim token that still resolves to a capability
 * row *this app issued* may name the shop that issued it, because the party
 * member holding a dead URL from a group chat has exactly one question and it
 * is who to ask. A token that resolves to nothing at all may name nothing —
 * the guarantee the whole capability model rests on is that a bearer token
 * reveals only its own record, and an unresolvable token has no record.
 *
 * Note what "readable" does *not* mean: it is not "verifiable". A live token
 * over a boat that has already sailed verifies fine, can claim nothing, and
 * still earns the shop's hand — which is the case a diver is likeliest to be
 * holding.
 */
describe("getClaimPageState (what a dead claim link may name and say)", () => {
  it("renders the form while the seat can still change hands", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);

    const state = await getClaimPageState(db, token);
    expect(state.kind).toBe("claimable");
    if (state.kind !== "claimable") throw new Error("unreachable");
    expect(state.data.shopName).toBe(shop.name);
    expect(state.data.seatName).toBe("Milo Member");
  });

  it("names the shop on a spent link — the ordinary dead claim", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    // Claiming revokes every capability on the booking, including this one.
    expect(
      await claimPartySeat(db, { token, fullName: "Milo Actual", email: "milo@example.com" }),
    ).toMatchObject({ ok: true });

    const state = await getClaimPageState(db, token);
    expect(state).toEqual({
      kind: "dead",
      cause: "claimed",
      shop: {
        name: shop.name,
        contactEmail: shop.contactEmail,
        contactPhone: shop.contactPhone,
        defaultLocale: shop.defaultLocale,
      },
    });
  });

  it("names the shop on an expired link", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    await db
      .update(bookingCapabilities)
      .set({ expiresAt: new Date(nowMs() - 60 * 60 * 1000) })
      .where(eq(bookingCapabilities.bookingId, memberOne.bookingId));

    const state = await getClaimPageState(db, token);
    expect(state.kind).toBe("dead");
    if (state.kind !== "dead") throw new Error("unreachable");
    expect(state.shop.name).toBe(shop.name);
    expect(state.cause).toBe("ended");
  });

  it("names the shop on a live link whose boat has already sailed", async () => {
    // "Readable" is not "verifiable": this token verifies fine and the seat
    // simply cannot change hands any more. The diver still deserves the hand.
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    await db
      .update(tripsWithDeleted)
      .set({
        startsAt: new Date(nowMs() - 2 * 60 * 60 * 1000),
        endsAt: new Date(nowMs() - 60 * 60 * 1000),
      })
      .where(eq(tripsWithDeleted.id, open.id));

    expect(await getClaimPageData(db, token)).toBeNull();
    const state = await getClaimPageState(db, token);
    expect(state.kind).toBe("dead");
    if (state.kind !== "dead") throw new Error("unreachable");
    expect(state.shop.name).toBe(shop.name);
    expect(state.cause).toBe("departed");
  });

  /**
   * A shop calls Saturday off for weather, or takes one seat off the boat.
   * `verifyBookingCapability` fails closed on both, and the page says which:
   * every party member who taps the forwarded URL learns the seat is gone.
   */
  it("names the shop when the shop called the departure off", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, open.id));

    expect(await getClaimPageData(db, token)).toBeNull();
    const state = await getClaimPageState(db, token);
    expect(state.kind).toBe("dead");
    if (state.kind !== "dead") throw new Error("unreachable");
    expect(state.shop.name).toBe(shop.name);
    expect(state.cause).toBe("trip_cancelled");
  });

  it("names the shop when the seat itself was canceled", async () => {
    const { db, shop, open } = await seededContext();
    const { lead, memberOne } = await bookParty(db, shop.id, open.id);
    const token = await claimTokenFor(db, shop.id, lead.bookingId, memberOne.bookingId);
    await cancelBooking(db, shop.id, memberOne.bookingId);

    expect(await getClaimPageData(db, token)).toBeNull();
    const state = await getClaimPageState(db, token);
    expect(state.kind).toBe("dead");
    if (state.kind !== "dead") throw new Error("unreachable");
    expect(state.shop.name).toBe(shop.name);
    expect(state.cause).toBe("seat_cancelled");
  });

  it("names nothing at all for a token that was never ours", async () => {
    const { db } = await seededContext();
    // `toEqual` on the whole answer, not a property check: the assertion that
    // matters is that no shop reaches the caller by any route.
    expect(await getClaimPageState(db, "not-a-real-token")).toEqual({ kind: "unknown" });
  });

  it("names nothing when the token was issued for a different purpose", async () => {
    // Purpose binding is part of "ours": a readiness link is not a claim link,
    // and holding one must not turn the claim page into a shop oracle.
    const { db, shop, open } = await seededContext();
    const { memberOne } = await bookParty(db, shop.id, open.id);
    const readiness = await issueBookingCapability(db, {
      shopId: shop.id,
      bookingId: memberOne.bookingId,
      purpose: "readiness",
    });
    if (!readiness) throw new Error("readiness capability setup failed");

    expect(await getClaimPageState(db, readiness.token)).toEqual({ kind: "unknown" });
  });
});

/**
 * H-20261014-parent-signs-minor-release (ADR 20261014-parent-signs-minor-release): a parent signs a child's
 * release from their own page. Only a seat this lead booked and declared
 * "Under 18", still unclaimed, not held and owing a release opens; everything
 * else is one refusal.
 */
describe("a parent signs a minor seat's release", () => {
  async function familyParty() {
    const { db, shop, open } = await seededContext();
    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Dana Parent",
        email: "dana.parent@example.com",
      },
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Mia Child",
        minorDeclared: true,
      },
      { actor: "public", shopId: shop.id, tripId: open.id, fullName: "Lee Friend" },
    ]);
    if (!outcome.ok) throw new Error(`party booking failed: ${outcome.reason}`);
    const [lead, mia, lee] = outcome.bookings;
    if (!lead || !mia || !lee) throw new Error("party booking incomplete");
    return { db, shop, open, lead, mia, lee };
  }

  it("offers it on the minor's seat and not on an adult friend's", async () => {
    const { db, shop, lead, mia, lee } = await familyParty();
    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(seats.find((seat) => seat.bookingId === mia.bookingId)?.signForMinor).toBe(true);
    expect(seats.find((seat) => seat.bookingId === lee.bookingId)?.signForMinor).toBe(false);
  });

  it("opens the minor's own release, which asks for a guardian", async () => {
    const { db, shop, lead, mia } = await familyParty();
    const opened = await openMinorSeatWaiver(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
      seatBookingId: mia.bookingId,
    });
    if (!opened.ok) throw new Error("expected the minor's release to open");
    const [record] = await db
      .select({ bookingId: waiverRecords.bookingId, status: waiverRecords.status })
      .from(waiverRecords)
      .where(and(eq(waiverRecords.bookingId, mia.bookingId)));
    expect(record).toMatchObject({ bookingId: mia.bookingId, status: "pending" });
    // The page the parent lands on draws Mia's release, and it asks for a guardian.
    const door = await partySeatWaiverKey(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
      seatBookingId: mia.bookingId,
    });
    expect(door?.door).toBe("sign");
    if (!door) throw new Error("expected the lead's key to Mia's release");
    expect(door.key.recordId).toBe(opened.recordId);
    const onPage = await getWaiverForToken(db, door.key);
    if (onPage.state !== "available")
      throw new Error(`expected a signable link, got ${onPage.state}`);
    expect(onPage.record.bookingId).toBe(mia.bookingId);
    const signer = await getWaiverSignerOnFile(db, onPage.record);
    expect(signer).toMatchObject({ fullName: "Mia Child", minorDeclared: true });
    // The same live link on a second tap, not a pile of them.
    const again = await openMinorSeatWaiver(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
      seatBookingId: mia.bookingId,
    });
    expect(again).toMatchObject({ ok: true });
  });

  it("refuses an adult's seat, another lead's seat, another shop, and the lead's own seat", async () => {
    const { db, shop, lead, mia, lee } = await familyParty();
    const other = await bookParty(db, shop.id, (await seededContext()).open.id);
    const tries = [
      { shopId: shop.id, leadBookingId: lead.bookingId, seatBookingId: lee.bookingId },
      { shopId: shop.id, leadBookingId: other.lead.bookingId, seatBookingId: mia.bookingId },
      {
        shopId: "00000000-0000-4000-8000-000000000000",
        leadBookingId: lead.bookingId,
        seatBookingId: mia.bookingId,
      },
      { shopId: shop.id, leadBookingId: lead.bookingId, seatBookingId: lead.bookingId },
    ];
    for (const input of tries) {
      expect(await openMinorSeatWaiver(db, input)).toEqual({ ok: false });
    }
  });

  it("stops once the seat is claimed: the claimant signs from their own link", async () => {
    const { db, shop, lead, mia } = await familyParty();
    const token = await claimTokenFor(db, shop.id, lead.bookingId, mia.bookingId);
    expect(
      await claimPartySeat(db, { token, fullName: "Mia Child", email: "mia.child@example.com" }),
    ).toMatchObject({ ok: true });
    expect(
      await openMinorSeatWaiver(db, {
        shopId: shop.id,
        leadBookingId: lead.bookingId,
        seatBookingId: mia.bookingId,
      }),
    ).toEqual({ ok: false });
    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(seats.find((seat) => seat.bookingId === mia.bookingId)?.signForMinor).toBe(false);
  });

  it("tells the minor's claim page that a parent signs with them", async () => {
    const { db, shop, lead, mia, lee } = await familyParty();
    const miaPage = await getClaimPageData(
      db,
      await claimTokenFor(db, shop.id, lead.bookingId, mia.bookingId),
    );
    const leePage = await getClaimPageData(
      db,
      await claimTokenFor(db, shop.id, lead.bookingId, lee.bookingId),
    );
    expect(miaPage?.minorDeclared).toBe(true);
    expect(leePage?.minorDeclared).toBe(false);
  });

  /**
   * Security review of H-20261014-parent-signs-minor-release: a seat typed with a known diver's own name and
   * email lands on that diver's record, not held, because the names match. The
   * lead must not be able to sign that person's release as their "guardian".
   */
  it("never opens a release for a diver the shop already knows", async () => {
    const { db, shop, open } = await seededContext();
    await createDiver(db, {
      shopId: shop.id,
      fullName: "Vera Known",
      email: "vera.known@example.com",
    });
    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Eve Booker",
        email: "eve.booker@example.com",
      },
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Vera Known",
        email: "vera.known@example.com",
        minorDeclared: true,
      },
    ]);
    if (!outcome.ok) throw new Error(`party booking failed: ${outcome.reason}`);
    const [lead, vera] = outcome.bookings;
    if (!lead || !vera) throw new Error("party booking incomplete");
    // Not held: the names match, so only the email rule stands in the way.
    expect(vera.identityUnconfirmed).toBe(false);
    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(seats.find((seat) => seat.bookingId === vera.bookingId)?.signForMinor).toBe(false);
    expect(
      await openMinorSeatWaiver(db, {
        shopId: shop.id,
        leadBookingId: lead.bookingId,
        seatBookingId: vera.bookingId,
      }),
    ).toEqual({ ok: false });
  });

  it("never opens one when the date of birth on file says the diver is an adult", async () => {
    const { db, shop, lead, mia } = await familyParty();
    const [seat] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, mia.bookingId));
    if (!seat) throw new Error("seat missing");
    await db
      .update(peopleWithRemoved)
      .set({ dateOfBirth: "1990-01-01" })
      .where(eq(peopleWithRemoved.id, seat.personId));
    expect(
      await openMinorSeatWaiver(db, {
        shopId: shop.id,
        leadBookingId: lead.bookingId,
        seatBookingId: mia.bookingId,
      }),
    ).toEqual({ ok: false });
  });

  /**
   * Security review F1: a seat whose person staff removed or erased is not a
   * release anyone signs from the party panel, and a removed lead opens none.
   */
  it.each(["removed", "erased"] as const)("never opens a release on a %s record", async (state) => {
    const { db, shop, lead, mia } = await familyParty();
    const personId = await personOfSeat(db, mia.bookingId);
    await db
      .update(peopleWithRemoved)
      .set(
        state === "removed"
          ? { deletedAt: new Date(nowMs()) }
          : { deletedAt: new Date(nowMs()), anonymizedAt: new Date(nowMs()) },
      )
      .where(eq(peopleWithRemoved.id, personId));
    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(seats.find((seat) => seat.bookingId === mia.bookingId)?.signForMinor).toBe(false);
    expect(
      await openMinorSeatWaiver(db, {
        shopId: shop.id,
        leadBookingId: lead.bookingId,
        seatBookingId: mia.bookingId,
      }),
    ).toEqual({ ok: false });
  });

  it("never opens one when the lead's own record is removed", async () => {
    const { db, shop, lead, mia } = await familyParty();
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: new Date(nowMs()) })
      .where(eq(peopleWithRemoved.id, await personOfSeat(db, lead.bookingId)));
    expect(
      await openMinorSeatWaiver(db, {
        shopId: shop.id,
        leadBookingId: lead.bookingId,
        seatBookingId: mia.bookingId,
      }),
    ).toEqual({ ok: false });
  });

  /**
   * Security review F2: "a person this booking made" is about the record, not
   * its email. A walk-in the shop already knows has no address either; once a
   * staff merge points the seat at that record, the lead signs nothing for it.
   */
  it("never opens one after a merge points the seat at a known diver with no email", async () => {
    const { db, shop, open, lead, mia } = await familyParty();
    const otherTrip = (await upcomingTripsWithCounts(db, shop.id)).find(
      (trip) => trip.id !== open.id,
    );
    if (!otherTrip) throw new Error("expected a second seeded trip");
    const earlier = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: otherTrip.id,
        fullName: "Gus Guardian",
        email: "gus.guardian@example.com",
      },
      { actor: "public", shopId: shop.id, tripId: otherTrip.id, fullName: "Mia Child" },
    ]);
    if (!earlier.ok) throw new Error(`earlier booking failed: ${earlier.reason}`);
    const knownSeat = earlier.bookings[1];
    if (!knownSeat) throw new Error("earlier party incomplete");
    const known = await personOfSeat(db, knownSeat.bookingId);
    const [owner] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
      .limit(1);
    if (!owner) throw new Error("expected the seeded owner");
    const merged = await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: await personOfSeat(db, mia.bookingId),
      survivorId: known,
      actorPersonId: owner.id,
    });
    expect(merged).toMatchObject({ ok: true });
    expect(await personOfSeat(db, mia.bookingId)).toBe(known);
    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(seats.find((seat) => seat.bookingId === mia.bookingId)?.signForMinor).toBe(false);
    expect(
      await openMinorSeatWaiver(db, {
        shopId: shop.id,
        leadBookingId: lead.bookingId,
        seatBookingId: mia.bookingId,
      }),
    ).toEqual({ ok: false });
  });

  /**
   * Dive-domain review F4 of layer r4-1: a teen with an address of their own
   * gets no parent's door (the security rule stands), so neither their claim
   * page nor the lead's panel may promise one. The panel says the path that
   * is left: send the link, and a parent or guardian signs with them.
   */
  it("promises the parent's door only where it exists, and says the link otherwise", async () => {
    const { db, shop, open } = await seededContext();
    const outcome = await createBookingParty(db, [
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Pat Parent",
        email: "pat.parent@example.com",
      },
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Kai Kid",
        minorDeclared: true,
      },
      {
        actor: "public",
        shopId: shop.id,
        tripId: open.id,
        fullName: "Tess Teen",
        email: "tess.teen@example.com",
        minorDeclared: true,
      },
    ]);
    if (!outcome.ok) throw new Error(`party booking failed: ${outcome.reason}`);
    const [lead, kai, tess] = outcome.bookings;
    if (!lead || !kai || !tess) throw new Error("party booking incomplete");
    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(seats.find((seat) => seat.bookingId === kai.bookingId)).toMatchObject({
      signForMinor: true,
      minorNote: null,
    });
    expect(seats.find((seat) => seat.bookingId === tess.bookingId)).toMatchObject({
      signForMinor: false,
      minorNote: "send_link",
    });
    const kaiPage = await getClaimPageData(
      db,
      await claimTokenFor(db, shop.id, lead.bookingId, kai.bookingId),
    );
    const tessPage = await getClaimPageData(
      db,
      await claimTokenFor(db, shop.id, lead.bookingId, tess.bookingId),
    );
    expect(kaiPage).toMatchObject({ minorDeclared: true, parentCanSign: true });
    expect(tessPage).toMatchObject({ minorDeclared: true, parentCanSign: false });
  });

  /**
   * Dive-domain review N7 of layer r4-1: a physician referral on the child's
   * form closes the parent's door (it must block), and the panel says why
   * rather than going silent.
   */
  it("says a physician's form is needed when the child's medical referred them", async () => {
    const { db, shop, lead, mia } = await familyParty();
    const opened = await openMinorSeatWaiver(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
      seatBookingId: mia.bookingId,
    });
    expect(opened).toMatchObject({ ok: true });
    await db
      .update(waiverRecords)
      .set({ status: "medical_review", medicalReviewRequired: true, ...diverSignatureFields() })
      .where(eq(waiverRecords.bookingId, mia.bookingId));
    const seats = await issuePartySeatClaims(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
    });
    expect(seats.find((seat) => seat.bookingId === mia.bookingId)).toMatchObject({
      signForMinor: false,
      minorNote: "physician",
    });
  });

  /**
   * The lead's key to a child's release is the panel's door, re-read every
   * time; another lead's, an adult's or the lead's own seat reaches nothing.
   */
  it("keys only the lead's own open door, and only the receipt once referred", async () => {
    const { db, shop, lead, mia, lee } = await familyParty();
    const other = await bookParty(db, shop.id, (await seededContext()).open.id);
    const opened = await openMinorSeatWaiver(db, {
      shopId: shop.id,
      leadBookingId: lead.bookingId,
      seatBookingId: mia.bookingId,
    });
    if (!opened.ok) throw new Error("expected the minor's release to open");
    for (const input of [
      { shopId: shop.id, leadBookingId: lead.bookingId, seatBookingId: lee.bookingId },
      { shopId: shop.id, leadBookingId: other.lead.bookingId, seatBookingId: mia.bookingId },
      { shopId: shop.id, leadBookingId: lead.bookingId, seatBookingId: lead.bookingId },
      { shopId: shop.id, leadBookingId: mia.bookingId, seatBookingId: mia.bookingId },
      {
        shopId: "00000000-0000-4000-8000-000000000000",
        leadBookingId: lead.bookingId,
        seatBookingId: mia.bookingId,
      },
    ]) {
      expect(await partySeatWaiverKey(db, input)).toBeNull();
    }
    const input = { shopId: shop.id, leadBookingId: lead.bookingId, seatBookingId: mia.bookingId };
    await db
      .update(waiverRecords)
      .set({ status: "medical_review", medicalReviewRequired: true, ...diverSignatureFields() })
      .where(eq(waiverRecords.id, opened.recordId));
    expect((await partySeatWaiverKey(db, input))?.door).toBe("physician");
  });
});
