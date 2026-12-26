import { describe, expect, it } from "vitest";
import type { Booking } from "@/db/schema";
import { aProfileBookingPayment, aProfileOrder } from "@/test/diver-money";
import { aDiverProfile, aPriorVisit, type DiverProfileOverrides } from "@/test/diver-profile";
import { aProfileBooking } from "@/test/profile-booking";
import type { DiverProfile } from "./diver-profile";
import { diverStanding } from "./diver-standing";

const NOW = new Date("2026-10-16T12:00:00Z");
const base = {
  now: NOW,
  shop: { timezone: "America/New_York", currency: "usd" },
  showMoney: true,
};

/**
 * `numberedDiveDay` is the database's own answer (`numberedDiveDay()` in
 * src/db/trips/dive-days.ts, selected beside the seat): false for a cancelled seat, a
 * no-show, a ride-along, a held seat or a departure nobody dived.
 */
function seat(id: string, startsAt: string, status: Booking["status"] = "booked") {
  return aProfileBooking({
    booking: { id, status, tripId: `trip-${id}` },
    trip: { id: `trip-${id}`, status: "scheduled", startsAt: new Date(startsAt) },
    numberedDiveDay: status === "booked",
    outWithShop: status === "booked",
  });
}

function diver(over: DiverProfileOverrides = {}): DiverProfile {
  return aDiverProfile(over);
}

describe("diverStanding", () => {
  it("counts dive days from sailed seats and imported visits, first and last on the shop's calendar", () => {
    const standing = diverStanding(
      diver({
        bookings: [
          seat("a", "2026-09-30T23:30:00Z"), // Sep 30 in Florida, Oct 1 in UTC
          seat("b", "2026-11-01T12:00:00Z"), // ahead: not a visit yet
          seat("c", "2026-08-01T12:00:00Z", "cancelled"),
        ],
        priorVisits: [aPriorVisit({ visitedOn: "2024-03-02" })],
      }),
      base,
    );
    expect(standing).toMatchObject({ diveDays: 2, since: "2024-03-02", lastOut: "2026-09-30" });
  });

  // The standing line counts what the milestone, the recap and
  // Your days count.
  it("counts a morning and an afternoon boat on one date as one dive day", () => {
    const standing = diverStanding(
      diver({
        bookings: [seat("am", "2026-09-30T12:00:00Z"), seat("pm", "2026-09-30T18:00:00Z")],
      }),
      base,
    );
    expect(standing).toMatchObject({ diveDays: 1, since: "2026-09-30", lastOut: "2026-09-30" });
  });

  it("does not count a no-show, or a seat the database says was no dive day", () => {
    const standing = diverStanding(
      diver({
        bookings: [
          seat("gone", "2026-09-20T12:00:00Z", "no_show"),
          { ...seat("rode", "2026-09-25T12:00:00Z"), numberedDiveDay: false },
          seat("dived", "2026-09-28T12:00:00Z"),
        ],
      }),
      base,
    );
    expect(standing).toMatchObject({ diveDays: 1, since: "2026-09-28", lastOut: "2026-09-28" });
  });

  // A partner who rides along every Saturday has no
  // dive days, and still reads when they were last out.
  it("keeps last out for a rider or snorkeler regular with no dive days", () => {
    const rode = (id: string, startsAt: string) => ({
      ...seat(id, startsAt),
      numberedDiveDay: false,
    });
    const standing = diverStanding(
      diver({
        bookings: [
          rode("sat1", "2026-10-03T12:00:00Z"),
          rode("sat2", "2026-10-10T12:00:00Z"),
          seat("gone", "2026-10-14T12:00:00Z", "no_show"),
        ],
      }),
      base,
    );
    expect(standing).toMatchObject({ diveDays: 0, since: null, lastOut: "2026-10-10" });
  });

  it("does not count an imported visit twice on a day with a seat, nor one that did not happen", () => {
    const standing = diverStanding(
      diver({
        bookings: [seat("a", "2026-09-30T12:00:00Z")],
        priorVisits: [
          aPriorVisit({ id: "visit-1", visitedOn: "2026-09-30", statusLabel: "Completed" }),
          aPriorVisit({ id: "visit-2", visitedOn: "2025-01-04", statusLabel: "Cancelled" }),
        ],
      }),
      base,
    );
    expect(standing).toMatchObject({ diveDays: 1, since: "2026-09-30", lastOut: "2026-09-30" });
  });

  it("counts money kept once per seat, in the shop's currency only", () => {
    const standing = diverStanding(
      diver({
        orders: [
          aProfileOrder({
            order: {
              id: "order-a",
              bookingId: "a",
              status: "partly_refunded",
              currency: "usd",
              totalCents: 25_000,
              amountPaidCents: 20_000,
              refundedCents: 5_000,
            },
          }),
          aProfileOrder({
            order: {
              id: "order-walk-in",
              bookingId: null,
              status: "paid",
              currency: "usd",
              totalCents: 4_000,
              amountPaidCents: 4_000,
              refundedCents: 0,
            },
          }),
          aProfileOrder({
            order: {
              id: "order-x",
              bookingId: "x",
              status: "paid",
              currency: "eur",
              totalCents: 9_900,
              amountPaidCents: 9_900,
              refundedCents: 0,
            },
          }),
        ],
        bookingPayments: [
          // Has an order: the order is the record, so this is not counted again.
          aProfileBookingPayment({
            booking: { id: "a" },
            payment: { status: "paid", currency: "usd", amountCents: 20_000 },
          }),
          aProfileBookingPayment({
            booking: { id: "b" },
            payment: { status: "deposit_paid", currency: "usd", amountCents: 5_000 },
          }),
          aProfileBookingPayment({
            booking: { id: "c" },
            payment: { status: "partly_refunded", currency: "usd", amountCents: 8_000 },
          }),
          aProfileBookingPayment({
            booking: { id: "d" },
            payment: { status: "unpaid", currency: "usd", amountCents: 8_000 },
          }),
        ],
      }),
      base,
    );
    expect(standing.spent).toEqual({ cents: 20_000 + 4_000 + 5_000 + 8_000, currency: "usd" });
  });

  it.each([
    ["unpaid", 8_000, null],
    ["deposit_paid", 5_000, 5_000],
    ["paid", 20_000, 20_000],
    ["partly_refunded", 7_500, 7_500],
    ["partly_refunded", null, null],
    ["waived", null, null],
    ["refunded", 0, null],
  ] as const)("counts a seat with no invoice, %s at %s, as %s", (status, amountCents, cents) => {
    const standing = diverStanding(
      diver({
        bookingPayments: [
          aProfileBookingPayment({
            booking: { id: "seat" },
            payment: { status, currency: "usd", amountCents },
          }),
        ],
      }),
      base,
    );
    expect(standing.spent).toEqual(cents === null ? null : { cents, currency: "usd" });
  });

  it("counts what a partly refunded order still holds, not that less the refund again", () => {
    const standing = diverStanding(
      diver({
        orders: [
          aProfileOrder({
            order: {
              bookingId: "a",
              status: "partly_refunded",
              currency: "usd",
              totalCents: 25_000,
              amountPaidCents: 20_000,
              refundedCents: 5_000,
            },
          }),
        ],
      }),
      base,
    );
    expect(standing.spent).toEqual({ cents: 20_000, currency: "usd" });
  });

  it("says no money to a reader who may not see it, and none at zero", () => {
    const paid = {
      orders: [
        aProfileOrder({
          order: {
            bookingId: "a",
            status: "paid",
            currency: "usd",
            totalCents: 100,
            amountPaidCents: 100,
            refundedCents: 0,
          },
        }),
      ],
    };
    expect(diverStanding(diver(paid), { ...base, showMoney: false }).spent).toBeNull();
    expect(diverStanding(diver(), base).spent).toBeNull();
  });

  it("carries the friends brought", () => {
    expect(diverStanding(diver({ friendsBrought: 2 }), base).friends).toBe(2);
  });
});
