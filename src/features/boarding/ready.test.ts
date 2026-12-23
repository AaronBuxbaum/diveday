import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  createCard,
  getBookingReadiness,
  reviewCard,
  upsertTripRequirements,
} from "@/db/boarding/readiness";
import {
  cancelBooking,
  confirmCarriedFacts,
  createBooking,
  setBookingLastDived,
} from "@/db/bookings/bookings";
import { getRentalFit, toDiverRentalFit } from "@/db/gear/rental-fit";
import { recordMoveAsk } from "@/db/messages/inbound-messages";
import { setBookingPayment } from "@/db/money/payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import {
  bookings,
  cards,
  courses,
  peopleWithRemoved,
  priorVisits,
  shops,
  tripsWithDeleted as tripTable,
  waiverRecords,
} from "@/db/schema/index";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { getTripRoster, listStaff, setTripStatus } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver } from "@/db/waivers/waivers";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import { diverTranslator } from "@/i18n/messages";
import { DIVER_LOCALES } from "@/i18n/settings";
import { nowDate } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { markArrived } from "@/test/arrivals";
import { cardReviewerId } from "@/test/card-reviewer";
import { fileScopedShopContext } from "@/test/db";
import { liveSeat } from "@/test/ready-page";
import { wholeCard } from "@/test/whole-card";
import { carriedPreparationForDiver, getBookedCard, getReadyPageData } from "./ready";
import { getReadyPageHead } from "./ready-head";
import { seatOwnerFacts } from "./ready-page";

const ctx = fileScopedShopContext();

async function seededBooking() {
  const { db, shop } = ctx;
  const [trip] = await upcomingTripsWithCounts(db, shop.id);
  if (!trip) throw new Error("demo trip missing");
  const [entry] = await getTripRoster(db, shop.id, trip.id);
  if (!entry) throw new Error("demo booking missing");
  return { db, shop, trip, booking: entry.booking, person: entry.person };
}

async function unpaidBooking() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id);
  const open = trips.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
  if (!open) throw new Error("expected seeded open trip missing");
  const booked = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: open.id,
    fullName: "Nora Quinn",
    email: "nora@example.com",
    phone: "+1-305-555-0199",
  });
  if (!booked.ok) throw new Error("setup booking failed");
  return { db, shop, open, bookingId: booked.bookingId };
}

describe("getReadyPageData", () => {
  it("gathers a live booking's readiness, and gates pay off without a Stripe account", async () => {
    const { db, trip, booking } = await seededBooking();
    const data = liveSeat(await getReadyPageData(db, booking.id));
    expect(data.detail.trip.title).toBe(trip.title);
    // No connected Stripe account in the seed, so pay-from-page stays off.
    expect(data.canPay).toBe(false);
  });

  it("marks a canceled booking so the page (and its write actions) refuse it", async () => {
    const { db, shop, booking } = await seededBooking();
    await cancelBooking(db, shop.id, booking.id);
    const data = await getReadyPageData(db, booking.id);
    if (!data) throw new Error("expected the cancelled seat");
    expect(data.kind).toBe("cancelled");
    expect(Object.keys(data).sort()).toEqual(["detail", "kind", "shop", "trip"]);
    expect(Object.keys(data.detail).sort()).toEqual(["shop", "trip"]);
  });

  it("reports a canceled departure separately from a canceled booking", async () => {
    // A blow-out cancels the trip and leaves every booking active, so the seat stays live.
    const { db, shop, trip, booking } = await seededBooking();
    expect(liveSeat(await getReadyPageData(db, booking.id)).departureCancelled).toBe(false);

    await setTripStatus(db, { shopId: shop.id, tripId: trip.id, status: "cancelled" });

    const data = liveSeat(await getReadyPageData(db, booking.id));
    expect(data.departureCancelled).toBe(true);
  });

  it("returns null for a booking that does not exist", async () => {
    const { db } = await seededBooking();
    await expect(getReadyPageData(db, "00000000-0000-4000-8000-000000000099")).resolves.toBeNull();
  });

  it("marks a priced seat the page cannot charge as owed at the shop, and a paid one not", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    expect(liveSeat(await getReadyPageData(db, bookingId)).owesAtShop).toBe(true);
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 12_000,
      provider: "cash",
      providerRef: null,
    });
    expect(liveSeat(await getReadyPageData(db, bookingId)).owesAtShop).toBe(false);
  });

  /** A released seat may already be resold, so the diver may not pay for or prepare it. */
  it("neither charges for nor prepares a seat the desk released", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    await upsertShopStripeAccount(db, shop.id, "acct_ready_released");
    await setShopStripeAccountStatus(db, "acct_ready_released", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    expect(liveSeat(await getReadyPageData(db, bookingId)).canPay).toBe(true);
    await db
      .update(bookings)
      .set({ status: "no_show", turnedAwayAt: nowDate(), turnedAwayReason: "payment" })
      .where(eq(bookings.id, bookingId));
    const released = await getReadyPageData(db, bookingId);
    if (released?.kind !== "released") throw new Error(`read ${released?.kind ?? "none"}`);
    expect(released).not.toHaveProperty("canPay");
    expect(released.detail).not.toHaveProperty("readiness");
    expect(seatOwnerFacts(released)).toEqual({
      personId: expect.any(String),
      rentalFit: null,
      welcomeOffer: { kind: "first_trip" },
      welcomeShared: false,
      welcomeHello: null,
    });
    expect(await getReadyPageHead(db, { shopId: shop.id, bookingId })).toMatchObject({
      turnedAway: true,
    });
    // Erasure-shaped: the fact without the category still reads turned away.
    await db.update(bookings).set({ turnedAwayReason: null }).where(eq(bookings.id, bookingId));
    expect(await getReadyPageHead(db, { shopId: shop.id, bookingId })).toMatchObject({
      turnedAway: true,
    });
  });

  it("offers the cancel for a plain booked seat on a future departure", async () => {
    const { db, bookingId } = await unpaidBooking();
    const data = liveSeat(await getReadyPageData(db, bookingId));
    expect(data.canCancelBooking).toBe(true);
    expect(data.cancelPreview).toBe("unpaid");
  });

  // `partly_refunded` both settles a seat and captures one.
  it("never offers pay again on a seat the shop has part-refunded", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    await upsertShopStripeAccount(db, shop.id, "acct_ready_partial");
    await setShopStripeAccountStatus(db, "acct_ready_partial", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "partly_refunded",
      currency: "usd",
      amountCents: 12_000,
      provider: "stripe",
      providerRef: "re_goodwill",
    });

    const data = liveSeat(await getReadyPageData(db, bookingId));

    expect(data.canPay).toBe(false);
    // And the money it still holds is money a cancellation would return.
    expect(data.cancelPreview).not.toBe("unpaid");
  });

  it("asks a refunded seat to pay at the shop, never online", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    await upsertShopStripeAccount(db, shop.id, "acct_ready_refunded");
    await setShopStripeAccountStatus(db, "acct_ready_refunded", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "refunded",
      currency: "usd",
      provider: "stripe",
      providerRef: "re_blown_out",
    });

    const data = liveSeat(await getReadyPageData(db, bookingId));

    expect(data.canPay).toBe(false);
    expect(data.owesAtShop).toBe(true);
  });

  /**
   * H-20261014-ask-to-move: "Ask to move" is offered exactly when a cancel would forfeit what
   * was paid, and says it was asked once it has been.
   */
  it("offers Ask to move only past the free window on a paid seat, then says it was asked", async () => {
    const { db, shop, open, bookingId } = await unpaidBooking();
    // Unpaid: a cancel costs nothing, so there is nothing to ask instead.
    expect(liveSeat(await getReadyPageData(db, bookingId)).moveAsk).toBeNull();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 12_000,
      provider: "stripe",
      providerRef: "pi_move_ask",
    });
    // Inside a generous window the cancel refunds.
    await db.update(tripTable).set({ cancellationWindowHours: 1 }).where(eq(tripTable.id, open.id));
    expect(liveSeat(await getReadyPageData(db, bookingId)).cancelPreview).toBe("refund");
    expect(liveSeat(await getReadyPageData(db, bookingId)).moveAsk).toBeNull();
    // A window wider than the time left: the cancel forfeits.
    await db
      .update(tripTable)
      .set({ cancellationWindowHours: 24 * 365 })
      .where(eq(tripTable.id, open.id));
    const past = liveSeat(await getReadyPageData(db, bookingId));
    expect(past.cancelPreview).toBe("forfeit");
    expect(past.moveAsk).toBe("open");
    const sentAt = nowDate();
    await recordMoveAsk(db, { shopId: shop.id, bookingId, note: "Any Saturday", now: sentAt });
    expect(liveSeat(await getReadyPageData(db, bookingId)).moveAsk).toEqual({
      note: "Any Saturday",
      sentAt,
    });
    // Refresh reads the persisted note and its original send time.
    expect(liveSeat(await getReadyPageData(db, bookingId)).moveAsk).toEqual({
      note: "Any Saturday",
      sentAt,
    });
    // A held seat is owed nothing.
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.id, bookingId));
    const held = await getReadyPageData(db, bookingId);
    expect(held?.kind).toBe("held");
    expect(held).not.toHaveProperty("moveAsk");
  });

  /** With no cancellation window a paid seat refunds nothing right away either. */
  it("offers Ask to move on a paid seat when the trip has no cancellation window", async () => {
    const { db, shop, open, bookingId } = await unpaidBooking();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 12_000,
      provider: "stripe",
      providerRef: "pi_move_ask_no_policy",
    });
    await db
      .update(tripTable)
      .set({ cancellationWindowHours: null })
      .where(eq(tripTable.id, open.id));
    const data = liveSeat(await getReadyPageData(db, bookingId));
    expect(data.cancelPreview).toBe("no_policy");
    expect(data.moveAsk).toBe("open");
  });

  it("withdraws the cancel once the seat is checked in", async () => {
    const { db, bookingId } = await unpaidBooking();
    // Checked in is a `booked` seat with the trail's arrival.
    await markArrived(db, bookingId);
    expect(liveSeat(await getReadyPageData(db, bookingId)).canCancelBooking).toBe(false);
  });

  it("withdraws the cancel once the seat is a no-show", async () => {
    const { db, bookingId } = await unpaidBooking();
    await db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, bookingId));
    const released = await getReadyPageData(db, bookingId);
    expect(released?.kind).toBe("released");
    expect(released).not.toHaveProperty("canCancelBooking");
  });

  it("holds the cancel open for the late-departure hour, and closes it after", async () => {
    // "Has this boat sailed?" allows an hour, and `selfCancelBooking` allows the same hour.
    const { db, open, bookingId } = await unpaidBooking();
    const midBuffer = new Date(open.startsAt.getTime() + 30 * 60 * 1000);
    const pastBuffer = new Date(open.startsAt.getTime() + 60 * 60 * 1000);
    expect(liveSeat(await getReadyPageData(db, bookingId, midBuffer)).canCancelBooking).toBe(true);
    expect(liveSeat(await getReadyPageData(db, bookingId, pastBuffer)).canCancelBooking).toBe(
      false,
    );
  });

  it("withdraws the cancel inside the late hour once the dock counted the diver aboard (H-20261015-aboard-diver-removal-at)", async () => {
    // `selfCancelBooking` refuses this seat (`aboardAtSeaBookingIds`), so the
    // page must not offer it.
    const { db, shop, open, bookingId } = await unpaidBooking();
    const midBuffer = new Date(open.startsAt.getTime() + 20 * 60 * 1000);
    expect(liveSeat(await getReadyPageData(db, bookingId, midBuffer)).canCancelBooking).toBe(true);
    const [recorder] = await listStaff(db, shop.id);
    if (!recorder) throw new Error("seeded staff missing");
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: open.id,
      bookingId,
      recordedByPersonId: recorder.person.id,
      status: "boarded",
      checkpoint: "departure",
      occurredAt: new Date(open.startsAt.getTime() + 5 * 60 * 1000),
    });
    expect(liveSeat(await getReadyPageData(db, bookingId, midBuffer)).canCancelBooking).toBe(false);
  });

  it("reads a waived booking as owing no refund, since there is no money to give back", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "waived",
      currency: "usd",
      amountCents: 0,
      provider: null,
      note: "Comp'd",
    });
    const data = liveSeat(await getReadyPageData(db, bookingId));
    expect(data.cancelPreview).toBe("unpaid");
    expect(data.canCancelBooking).toBe(true);
  });

  // ADR 20260821-currency-is-what-catches-people
  it("reads back the diver's own currency answer, and nothing before they give one", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    const before = liveSeat(await getReadyPageData(db, bookingId));
    expect(before).not.toBeNull();
    expect(before.lastDivedBand).toBeNull();
    const readinessBefore = before.detail.readiness;

    expect(
      await setBookingLastDived(db, { shopId: shop.id, bookingId, band: "over_five_years" }),
    ).toBe(true);
    const data = liveSeat(await getReadyPageData(db, bookingId));
    expect(data.lastDivedBand).toBe("over_five_years");
    // And it moves nothing else: currency is not a gate.
    expect(data.detail.readiness).toEqual(readinessBefore);
  });

  it("refuses to record currency against a canceled seat", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    await cancelBooking(db, shop.id, bookingId);
    expect(await setBookingLastDived(db, { shopId: shop.id, bookingId, band: "this_season" })).toBe(
      false,
    );
  });

  it("refuses to record currency for another shop's booking", async () => {
    const { db, bookingId } = await unpaidBooking();
    expect(
      await setBookingLastDived(db, {
        shopId: "00000000-0000-4000-8000-000000000099",
        bookingId,
        band: "this_season",
      }),
    ).toBe(false);
    expect(liveSeat(await getReadyPageData(db, bookingId)).lastDivedBand).toBeNull();
  });

  /** The emergency contact reaches the page as an explicit two-field projection. */
  it("carries the diver's own emergency contact, and null where they gave none", async () => {
    const { db, bookingId } = await unpaidBooking();
    const fresh = liveSeat(await getReadyPageData(db, bookingId));
    expect(fresh.diver.emergencyContact).toEqual({ name: null, phone: null });

    const { db: seeded, booking } = await seededBooking();
    const named = liveSeat(await getReadyPageData(seeded, booking.id));
    expect(named.diver.emergencyContact).toHaveProperty("name");
    expect(named.diver.emergencyContact).toHaveProperty("phone");
    // The whole person row never crosses: two fields, and no more.
    expect(Object.keys(named.diver.emergencyContact ?? {}).sort()).toEqual(["name", "phone"]);
  });

  it("carries when the seat was booked, and whether the question has been answered", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    const data = liveSeat(await getReadyPageData(db, bookingId));
    expect(data.bookingCreatedAt).toBeInstanceOf(Date);
    // Nothing backfills the answer — an unasked question reads as unanswered.
    expect(data.carriedFactsConfirmedAt).toBeNull();

    expect(await confirmCarriedFacts(db, { shopId: shop.id, bookingId })).toBe(true);
    expect(liveSeat(await getReadyPageData(db, bookingId)).carriedFactsConfirmedAt).toBeInstanceOf(
      Date,
    );
  });

  it("claims no fit confirmation for a fit nobody kept", async () => {
    const { db, bookingId } = await unpaidBooking();
    expect(liveSeat(await getReadyPageData(db, bookingId)).diver.fitConfirmation).toBeNull();
  });

  // Whether a course student's packing list suggests a logbook.
  it("says whether the diver holds any certification card, verified or not", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    expect(liveSeat(await getReadyPageData(db, bookingId)).diver.holdsCertification).toBe(false);
    const [seat] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    const card = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: seat.personId,
      agency: "padi",
      level: "open_water",
      identifier: "PADI-OW-LOGBOOK",
    });
    expect(card, "an unreviewed card").not.toBeNull();
    expect(liveSeat(await getReadyPageData(db, bookingId)).diver.holdsCertification).toBe(true);
  });
});

/**
 * A held seat may not be the matched person (a shared family email), so its link reads back none
 * of their particulars until staff confirm (H-20260724-one-person-per-email).
 */
describe("a held seat's ready page", () => {
  it("withholds the matched person's contact and sizes until staff confirm who it is", async () => {
    const { db, shop, booking, person } = await seededBooking();
    await db
      .update(peopleWithRemoved)
      .set({ emergencyContactName: "Held Contact", emergencyContactPhone: "555-0101" })
      .where(eq(peopleWithRemoved.id, booking.personId));
    const onFile = toDiverRentalFit(await getRentalFit(db, shop.id, booking.personId));

    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Tom Marsh" })
      .where(eq(bookings.id, booking.id));
    const held = await getReadyPageData(db, booking.id);
    if (held?.kind !== "held") throw new Error(`read ${held?.kind ?? "none"}`);
    expect(seatOwnerFacts(held)).toBeNull();
    expect(held).not.toHaveProperty("diver");
    expect(Object.keys(held.detail).sort()).toEqual(["shop", "trip"]);
    const text = JSON.stringify(held);
    for (const secret of ["Held Contact", "555-0101", person.fullName]) {
      expect(text).not.toContain(secret);
    }

    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: null })
      .where(eq(bookings.id, booking.id));
    const confirmed = liveSeat(await getReadyPageData(db, booking.id));
    expect(confirmed.diver.emergencyContact).toEqual({ name: "Held Contact", phone: "555-0101" });
    expect(confirmed.diver.rentalFit).toEqual(onFile);
  });

  it("stays withheld when the desk releases it, and cancelled wins over both", async () => {
    const { db, shop, booking } = await seededBooking();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate(), status: "no_show" })
      .where(eq(bookings.id, booking.id));
    const released = await getReadyPageData(db, booking.id);
    expect(released).toMatchObject({ kind: "released", diver: null });

    await db.update(bookings).set({ status: "booked" }).where(eq(bookings.id, booking.id));
    await cancelBooking(db, shop.id, booking.id);
    expect(await getReadyPageData(db, booking.id)).toMatchObject({ kind: "cancelled" });
  });
});

/** Reads the seeded demo shop, so a fabricated row cannot agree with the query by construction. */
describe("carriedPreparationForDiver", () => {
  it("finds what the shop holds for a diver who prepared", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const rosters = await Promise.all(trips.map((trip) => getTripRoster(db, shop.id, trip.id)));

    // Whichever seeded diver carries anything, so a new seed scenario does not break this.
    const carried = await Promise.all(
      [...new Set(rosters.flat().map((entry) => entry.person.id))].map((personId) =>
        carriedPreparationForDiver(db, { shopId: shop.id, personId, hasRentalFit: false }),
      ),
    );
    const someone = carried.find((items) => items.length > 0);
    expect(
      someone,
      "no seeded diver has a release or a card — the reader found nothing",
    ).toBeTruthy();
    // Only ever these, and never a duplicate.
    for (const items of carried) {
      expect(new Set(items).size).toBe(items.length);
      for (const item of items) expect(["waiver", "certification", "fit"]).toContain(item);
    }
  });

  /** Fails closed. `hasRentalFit` is the caller's fact, the one thing this reader takes on trust. */
  it("claims nothing for a person the shop holds nothing for", async () => {
    const { db, shop } = ctx;
    const [stranger] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Never Prepared" })
      .returning();
    if (!stranger) throw new Error("person insert failed");

    expect(
      await carriedPreparationForDiver(db, {
        shopId: shop.id,
        personId: stranger.id,
        hasRentalFit: false,
      }),
    ).toEqual([]);
    expect(
      await carriedPreparationForDiver(db, {
        shopId: shop.id,
        personId: stranger.id,
        hasRentalFit: true,
      }),
    ).toEqual(["fit"]);
  });

  it("answers nothing when asked about a diver under the wrong shop", async () => {
    const { db, shop } = ctx;
    const [trip] = await upcomingTripsWithCounts(db, shop.id);
    if (!trip) throw new Error("demo trip missing");
    const [entry] = await getTripRoster(db, shop.id, trip.id);
    if (!entry) throw new Error("demo booking missing");
    const [other] = await db
      .insert(shops)
      .values({ name: "Rival Reef", slug: "rival-carried-prep", timezone: "UTC" })
      .returning();
    if (!other) throw new Error("second shop insert failed");

    expect(
      await carriedPreparationForDiver(db, {
        shopId: other.id,
        personId: entry.person.id,
        hasRentalFit: false,
      }),
    ).toEqual([]);
  });
});

/** The first paint's narrow read, which must agree with the full loader on every masthead fact. */
describe("getBookedCard", () => {
  it("states the masthead's facts exactly as the full loader does", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    const card = await getBookedCard(db, { shopId: shop.id, bookingId });
    const data = liveSeat(await getReadyPageData(db, bookingId));
    if (!card) throw new Error("expected both reads to resolve");
    expect(card.trip).toEqual({
      id: data.detail.trip.id,
      title: data.detail.trip.title,
      startsAt: data.detail.trip.startsAt,
      endsAt: data.detail.trip.endsAt,
    });
    expect(card.shop).toMatchObject({
      name: data.detail.shop.name,
      slug: data.shop.slug,
      timezone: data.detail.shop.timezone,
      defaultLocale: data.shop.defaultLocale,
      dockCallMinutes: data.shop.dockCallMinutes,
    });
    expect(card.days).toEqual(data.meetingDays);
    expect(card.courseSession).toBe(data.courseSession);
    expect(card.greetingName).toBe("Nora Quinn");
    expect(card.pickup).toEqual({
      time: data.pickupTime,
      location: data.hotelPickupLocation,
    });
    expect(card.bookingCancelled).toBe(false);
    expect(card.departureCancelled).toBe(false);
  });

  // Hotel pickups switched off (the Features page) stops the question only: a
  // pickup a seat already holds still happens, so both reads still say it.
  it("still says a pickup already set after the shop stops offering them", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    await db
      .update(bookings)
      .set({ hotelPickupLocation: "Harbor Inn", pickupTime: "07:15" })
      .where(eq(bookings.id, bookingId));
    await db.update(shops).set({ offersHotelPickup: true }).where(eq(shops.id, shop.id));
    expect((await getBookedCard(db, { shopId: shop.id, bookingId }))?.pickup).toEqual({
      time: "07:15",
      location: "Harbor Inn",
    });

    await db.update(shops).set({ offersHotelPickup: false }).where(eq(shops.id, shop.id));
    expect((await getBookedCard(db, { shopId: shop.id, bookingId }))?.pickup).toEqual({
      time: "07:15",
      location: "Harbor Inn",
    });
    const data = liveSeat(await getReadyPageData(db, bookingId));
    expect([data.hotelPickupLocation, data.pickupTime]).toEqual(["Harbor Inn", "07:15"]);
    expect(data.offersHotelPickup).toBe(false);
  });

  it("says when the seat or the departure is gone, so the page can decline the fast path", async () => {
    const { db, shop, open, bookingId } = await unpaidBooking();
    await cancelBooking(db, shop.id, bookingId);
    expect((await getBookedCard(db, { shopId: shop.id, bookingId }))?.bookingCancelled).toBe(true);
    await setTripStatus(db, { shopId: shop.id, tripId: open.id, status: "cancelled" });
    expect((await getBookedCard(db, { shopId: shop.id, bookingId }))?.departureCancelled).toBe(
      true,
    );
  });

  // H-20261014-boat-count-milestones: the diver's side of a regular's milestone, said on the booked moment.
  it("names a milestone boat, counting the shop's imported visits, and only that boat", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    expect((await getBookedCard(db, { shopId: shop.id, bookingId }))?.milestone).toBeNull();
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    if (!seat) throw new Error("seat missing");
    await db.insert(priorVisits).values(
      Array.from({ length: 9 }, (_, index) => ({
        shopId: shop.id,
        personId: seat.personId,
        visitedOn: `2024-0${index + 1}-10`,
        dedupeKey: `ready-milestone-${index}`,
        importedAt: nowDate(),
      })),
    );
    expect((await getBookedCard(db, { shopId: shop.id, bookingId }))?.milestone).toBe(10);
    expect((await getBookedCard(db, { shopId: shop.id, bookingId }))?.milestone).toBe(10);
    // A held seat speaks for a record nobody has matched yet: no count of it.
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "N. Q." })
      .where(eq(bookings.id, bookingId));
    expect((await getBookedCard(db, { shopId: shop.id, bookingId }))?.milestone).toBeNull();
  });

  it("greets a held identity by the name it was booked as, never the matched record's", async () => {
    const { db, shop, bookingId } = await unpaidBooking();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "N. Q." })
      .where(eq(bookings.id, bookingId));
    expect((await getBookedCard(db, { shopId: shop.id, bookingId }))?.greetingName).toBe("N. Q.");
  });

  /** The card reads no readiness, so its heading must be true of every live booking: a seat, not boarding. */
  it("still resolves for a medical_review or certification_insufficient booking, and its heading claims only the seat", async () => {
    const { db, shop, open, bookingId } = await unpaidBooking();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId });
    if (!issued.ok) throw new Error(`waiver issue failed: ${issued.reason}`);
    const signed = await completeWaiver(db, issued.key, {
      signerName: "Nora Quinn",
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    });
    if (!signed.ok) throw new Error("waiver completion failed");
    await db
      .update(waiverRecords)
      .set({ status: "medical_review", medicalReviewRequired: true })
      .where(eq(waiverRecords.bookingId, bookingId));
    await upsertTripRequirements(db, {
      shopId: shop.id,
      tripId: open.id,
      requiresWaiver: true,
      minimumCertificationLevel: "rescue",
      requiredSpecialties: [],
      requiresNitrox: false,
      requiresPayment: false,
    });
    const [nora] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    if (!nora) throw new Error("booking row missing");
    const lowerCard = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: nora.personId,
      agency: "padi",
      level: "open_water",
      identifier: "PADI-OW-SEAT-CLAIM",
    });
    if (!lowerCard) throw new Error("expected certification to insert");
    await reviewCard(db, {
      kind: "level",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: lowerCard.id,
      status: "verified",
    });

    const readiness = await getBookingReadiness(db, shop.id, bookingId);
    expect(readiness?.status).toBe("blocked");
    expect(readiness?.blockers).toContainEqual(expect.objectContaining({ code: "medical_review" }));
    expect(readiness?.blockers).toContainEqual(
      expect.objectContaining({ code: "certification_insufficient" }),
    );

    const card = await getBookedCard(db, { shopId: shop.id, bookingId });
    expect(card?.bookingCancelled).toBe(false);
    for (const locale of DIVER_LOCALES) {
      const heading = diverTranslator(locale)("booking.confirmedHeading", {
        name: card?.greetingName.split(" ")[0] ?? "",
      });
      expect(heading, locale).not.toMatch(/on the boat|a bordo|aboard/i);
    }
    expect(diverTranslator("en-US")("booking.confirmedHeading", { name: "Nora" })).toBe(
      "You’ve got a seat, Nora",
    );
    expect(diverTranslator("es-ES")("booking.confirmedHeading", { name: "Nora" })).toBe(
      "Tu plaza está reservada, Nora",
    );
  });

  it("resolves nothing for a booking that does not exist", async () => {
    const { db, shop } = await unpaidBooking();
    expect(
      await getBookedCard(db, {
        shopId: shop.id,
        bookingId: "00000000-0000-4000-8000-000000000000",
      }),
    ).toBeNull();
  });

  it("resolves nothing for a booking under another shop, whatever id the caller holds", async () => {
    const { db, bookingId } = await unpaidBooking();
    expect(
      await getBookedCard(db, {
        shopId: "00000000-0000-4000-8000-000000000000",
        bookingId,
      }),
    ).toBeNull();
  });
});

/**
 * The nitrox planning line rides
 * `nitroxCardVerified`, so a held seat never reads the matched person's card,
 * and an imported card waits for its confirm, as the fill gate does.
 */
describe("getReadyPageData — the nitrox card behind the planning line", () => {
  async function bookingWithCard(values: Partial<typeof cards.$inferInsert> = {}) {
    const { db, shop, bookingId } = await unpaidBooking();
    const [booking] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    if (!booking) throw new Error("booking missing");
    const [card] = await db
      .insert(cards)
      .values(
        wholeCard({
          kind: "nitrox",
          shopId: shop.id,
          personId: booking.personId,
          agency: "ssi",
          identifier: "N-4471",
          status: "verified",
          ...values,
        }),
      )
      .returning();
    if (!card) throw new Error("card missing");
    return { db, bookingId, cardId: card.id };
  }

  it("never reads the matched person's card for a held seat", async () => {
    const { db, bookingId } = await bookingWithCard();
    expect(liveSeat(await getReadyPageData(db, bookingId)).diver.nitroxCardVerified).toBe(true);
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Nora Q" })
      .where(eq(bookings.id, bookingId));
    const held = await getReadyPageData(db, bookingId);
    expect(held?.kind).toBe("held");
    expect(JSON.stringify(held)).not.toContain("nitroxCard");
  });

  it("waits for a staffer to confirm an imported card", async () => {
    const { db, bookingId, cardId } = await bookingWithCard({ importedAt: nowDate() });
    expect(liveSeat(await getReadyPageData(db, bookingId)).diver.nitroxCardVerified).toBe(false);
    await db
      .update(cards)
      .set({ reviewedByPersonId: sql`person_id`, reviewedAt: nowDate() })
      .where(eq(cards.id, cardId));
    expect(liveSeat(await getReadyPageData(db, bookingId)).diver.nitroxCardVerified).toBe(true);
  });
});

it("the immediate booked card pairs authored places only with the full meeting plan", async () => {
  const { db, shop, bookingId, open: trip } = await unpaidBooking();
  const [course] = await db.select().from(courses).where(eq(courses.shopId, shop.id)).limit(1);
  if (!course) throw new Error("seeded course missing");
  await db.update(tripTable).set({ courseId: course.id }).where(eq(tripTable.id, trip.id));
  const before = await getBookedCard(db, { shopId: shop.id, bookingId });
  if (!before?.days?.length) throw new Error("seeded meeting day missing");
  const plan = before.days.map((_, i) => ({
    title: `Day ${i + 1}`,
    meetingPlace: `Authored place ${i + 1}`,
    items: [],
  }));
  await db
    .update(courses)
    .set({ scheduleDays: plan })
    .where(and(eq(courses.id, course.id), eq(courses.shopId, shop.id)));
  const fullReady = liveSeat(await getReadyPageData(db, bookingId));
  expect(fullReady.trip.course).toMatchObject({ scheduleDays: plan });
  const matched = await getBookedCard(db, { shopId: shop.id, bookingId });
  expect(matched?.days?.map((day) => day.meetingPlace)).toEqual(
    plan.map((day) => day.meetingPlace),
  );
  await db
    .update(courses)
    .set({
      scheduleDays: [...plan, { title: "Extra day", meetingPlace: "Do not guess", items: [] }],
    })
    .where(eq(courses.id, course.id));
  const partial = await getBookedCard(db, { shopId: shop.id, bookingId });
  expect(partial?.days?.every((day) => day.meetingPlace === undefined)).toBe(true);
});
