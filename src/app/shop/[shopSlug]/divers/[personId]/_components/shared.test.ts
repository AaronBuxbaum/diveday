import { describe, expect, it } from "vitest";
import type { Booking, BookingPayment, Certification, Order } from "@/db/schema";
import { aLevelCard, aNitroxCard, aSpecialtyCard } from "@/test/cards";
import { aProfileBookingPayment, aProfileOrder } from "@/test/diver-money";
import { aDiverProfile } from "@/test/diver-profile";
import { aProfileBooking } from "@/test/profile-booking";
import { cardsNeedingLookCount, type DiverProfile, unpaidBookingCount } from "./shared";

/** The signals the record's top cards wear a "Needs attention" badge for. */
describe("unpaidBookingCount", () => {
  function profile(input: {
    bookings: { id: string; status?: Booking["status"] }[];
    orders?: { bookingId: string | null; status: Order["status"] }[];
    payments?: { bookingId: string; status: BookingPayment["status"] }[];
  }): DiverProfile {
    return aDiverProfile({
      bookings: input.bookings.map((booking) =>
        aProfileBooking({ booking: { id: booking.id, status: booking.status ?? "booked" } }),
      ),
      orders: (input.orders ?? []).map((order) => aProfileOrder({ order })),
      bookingPayments: (input.payments ?? []).map((payment) =>
        aProfileBookingPayment({
          booking: { id: payment.bookingId },
          payment: { status: payment.status },
        }),
      ),
    });
  }

  it("counts a seat whose order is still open", () => {
    expect(
      unpaidBookingCount(
        profile({ bookings: [{ id: "b1" }], orders: [{ bookingId: "b1", status: "open" }] }),
      ),
    ).toBe(1);
  });

  it("does not count a seat whose order is settled", () => {
    for (const status of ["paid", "void", "refunded", "uncollectible"] as const) {
      expect(
        unpaidBookingCount(
          profile({ bookings: [{ id: "b1" }], orders: [{ bookingId: "b1", status }] }),
        ),
      ).toBe(0);
    }
  });

  it("falls back to the booking's own payment status when no order was raised", () => {
    expect(
      unpaidBookingCount(
        profile({ bookings: [{ id: "b1" }], payments: [{ bookingId: "b1", status: "unpaid" }] }),
      ),
    ).toBe(1);
    for (const status of ["paid", "deposit_paid", "waived", "refunded"] as const) {
      expect(
        unpaidBookingCount(
          profile({ bookings: [{ id: "b1" }], payments: [{ bookingId: "b1", status }] }),
        ),
      ).toBe(0);
    }
  });

  it("does not call an un-invoiced seat unpaid — nothing is owed until something is raised", () => {
    expect(unpaidBookingCount(profile({ bookings: [{ id: "b1" }] }))).toBe(0);
  });

  it("ignores canceled seats — a void or a refund is not somebody owing money", () => {
    expect(
      unpaidBookingCount(
        profile({
          bookings: [{ id: "b1", status: "cancelled" }],
          orders: [{ bookingId: "b1", status: "open" }],
        }),
      ),
    ).toBe(0);
  });

  it("lets the order win over the booking's payment row — it is the billing record", () => {
    expect(
      unpaidBookingCount(
        profile({
          bookings: [{ id: "b1" }],
          orders: [{ bookingId: "b1", status: "paid" }],
          payments: [{ bookingId: "b1", status: "unpaid" }],
        }),
      ),
    ).toBe(0);
  });
});

type CardFacts = { status: Certification["status"]; importedAt?: Date; reviewedAt?: Date };

describe("cardsNeedingLookCount", () => {
  function cards(input: {
    level?: CardFacts[];
    specialty?: CardFacts[];
    nitrox?: CardFacts[];
  }): DiverProfile {
    return aDiverProfile({
      certifications: (input.level ?? []).map((card) => aLevelCard(card)),
      specialtyCertifications: (input.specialty ?? []).map((card) => aSpecialtyCard(card)),
      nitroxCertifications: (input.nitrox ?? []).map((card) => aNitroxCard(card)),
    });
  }

  it("counts every card awaiting review, whatever kind it is", () => {
    expect(
      cardsNeedingLookCount(
        cards({
          level: [{ status: "pending" }],
          specialty: [{ status: "pending" }],
          nitrox: [{ status: "pending" }],
        }),
      ),
    ).toBe(3);
  });

  it("counts an imported specialty or nitrox card whose gate is still shut (H-20260725-two-findings-dive-domain)", () => {
    const imported: CardFacts = { status: "verified", importedAt: new Date("2026-07-01") };
    expect(cardsNeedingLookCount(cards({ specialty: [imported], nitrox: [imported] }))).toBe(2);
  });

  it("does not count an imported level card — it cleared readiness on arrival", () => {
    expect(
      cardsNeedingLookCount(
        cards({ level: [{ status: "verified", importedAt: new Date("2026-07-01") }] }),
      ),
    ).toBe(0);
  });

  it("counts nothing once every card is certified and confirmed", () => {
    const confirmed: CardFacts = {
      status: "verified",
      importedAt: new Date("2026-07-01"),
      reviewedAt: new Date("2026-07-02"),
    };
    expect(
      cardsNeedingLookCount(
        cards({ level: [confirmed], specialty: [confirmed], nitrox: [confirmed] }),
      ),
    ).toBe(0);
  });
});
