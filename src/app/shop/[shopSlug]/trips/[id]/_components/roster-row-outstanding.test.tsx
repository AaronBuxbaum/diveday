// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { renderStaff } from "@/test/staff-intl";
import { rowOutstanding } from "./roster-row-outstanding";
import { entry, readinessRow, renderRoster, seatFacts, signedWaiver } from "./roster-test-fixtures";
import type { ReadinessByBooking, WaiverByBooking } from "./types";

afterEach(cleanup);

/**
 * **The fare stands, so the package is said first**
 * (H-20260916-unconfirmed-identity-withhold-cost).
 */
describe("unused package dives on the payment control", () => {
  const renderSeat = (
    paymentStatus: "unpaid" | "paid",
    options: { held?: boolean; dives?: number } = {},
  ) => {
    const seat = entry("k", "Rosa Regular");
    if (options.held) {
      (seat.booking as { identityUnconfirmedAt: Date | null }).identityUnconfirmedAt = new Date(
        "2026-10-01T12:00:00Z",
      );
    }
    return renderRoster({
      roster: [seat],
      readiness: new Map([
        ["k", { ...readinessRow("ready"), paymentStatus }],
      ]) as ReadinessByBooking,
      waivers: new Map([["k", signedWaiver]]) as WaiverByBooking,
      requiresPayment: true,
      packageDivesByBooking: new Map(options.dives === 0 ? [] : [["k", options.dives ?? 4]]),
    });
  };

  it("names the count beside an unpaid seat", () => {
    renderSeat("unpaid");
    expect(screen.getByTestId("payment-package-note")).toHaveTextContent(
      "Has 4 unused package dives for this trip",
    );
  });

  it("says nothing once the seat is paid: that fare stands", () => {
    renderSeat("paid");
    expect(screen.queryByTestId("payment-package-note")).toBeNull();
  });

  it("says nothing for a diver with no dives this trip could take", () => {
    renderSeat("unpaid", { dives: 0 });
    expect(screen.queryByTestId("payment-package-note")).toBeNull();
  });

  it("on a held seat, sends the desk to the identity question first and names no count", () => {
    renderSeat("unpaid", { held: true });
    const note = screen.getByTestId("payment-package-note");
    expect(note).toHaveTextContent(
      "Rosa Regular has unused package dives. Confirm who this is before taking payment.",
    );
    expect(note).not.toHaveTextContent(/\d/);
  });
});

/**
 * `rowOutstanding` reads the seat's facts, two lines `rowIdentity` drew and the
 * desk-private lines `rowReasonList` set aside; the test hands it those three
 * instead of running the builders before it.
 */
describe("rowOutstanding, from the seat's facts and three drawn parts", () => {
  const drawn = {
    identityContact: null,
    packageNote: null,
    deskPrivateLines: [],
    textable: false,
  };
  const signed = new Map([["o", signedWaiver]]) as WaiverByBooking;

  it.each([
    [false, "Payment: Deposit paid · Marked paid at the counter"],
    [true, "Payment: Extras paid"],
  ])(
    "names a counter payment as the fare's only when it was (extras only: %s)",
    (paidOnlyExtras, line) => {
      const seat = seatFacts(entry("o", "Rene Marsh"), {
        readiness: new Map([
          ["o", { ...readinessRow("ready"), paymentStatus: "deposit_paid", paidOnlyExtras }],
        ]) as ReadinessByBooking,
        waivers: signed,
        requiresPayment: true,
      });
      const { paymentRemedy } = rowOutstanding({
        ...seat,
        ...drawn,
        paymentSource: "Marked paid at the counter",
      });
      renderStaff(<>{paymentRemedy}</>);
      expect(screen.getByText(/^Payment:/)).toHaveTextContent(line);
      expect(screen.queryAllByText(/Marked paid/)).toHaveLength(paidOnlyExtras ? 0 : 1);
    },
  );

  it("has no work for a ready seat on a trip that takes no payment", () => {
    const seat = seatFacts(entry("o", "Rene Marsh"), {
      readiness: new Map([["o", readinessRow("ready")]]) as ReadinessByBooking,
      waivers: signed,
    });
    expect(rowOutstanding({ ...seat, ...drawn }).hasWork).toBe(false);
  });

  it("keeps the party waiver entry on a fully signed seat", () => {
    const seat = seatFacts(entry("o", "Rene Marsh"), {
      readiness: new Map([["o", readinessRow("ready")]]) as ReadinessByBooking,
      waivers: signed,
    });
    expect(rowOutstanding({ ...seat, ...drawn, partyLeadId: "lead" }).hasWork).toBe(true);
  });

  it("has work once the trip takes payment, so the control stays put either way", () => {
    const seat = seatFacts(entry("o", "Rene Marsh"), {
      readiness: new Map([["o", readinessRow("ready")]]) as ReadinessByBooking,
      waivers: signed,
      requiresPayment: true,
    });
    expect(rowOutstanding({ ...seat, ...drawn }).hasWork).toBe(true);
  });

  it("has work when the desk set a line aside", () => {
    const seat = seatFacts(entry("o", "Rene Marsh"), {
      readiness: new Map([["o", readinessRow("ready")]]) as ReadinessByBooking,
      waivers: signed,
    });
    const deskPrivateLines = [{ key: "recency", text: "Last dived long ago", tone: "warning" }];
    expect(
      rowOutstanding({ ...seat, ...drawn, deskPrivateLines } as Parameters<
        typeof rowOutstanding
      >[0]).hasWork,
    ).toBe(true);
  });
});

describe("a seat a physician refused", () => {
  const refused = (refusalRetired: boolean, participantType: "diver" | "rider" = "diver") =>
    renderRoster({
      roster: [entry("r", "Rae Quill", { participantType })],
      readiness: new Map([
        [
          "r",
          {
            ...readinessRow("blocked", [{ code: "medical_not_cleared", params: undefined }]),
            seatWaiver: {
              standing: "medical_not_cleared",
              control: refusalRetired ? "none" : "medical_not_cleared",
              refusalRetired,
            },
          },
        ],
      ]) as ReadinessByBooking,
      waivers: new Map([["r", signedWaiver]]) as WaiverByBooking,
    });

  it("offers any staffer the paper form, which clears the diver", () => {
    refused(false);
    expect(screen.getByRole("button", { name: "Mark signed on paper" })).toBeVisible();
  });

  it("offers it once, beside the fresh link, after the refusal is retired", () => {
    refused(true);
    expect(screen.getAllByRole("button", { name: "Mark signed on paper" })).toHaveLength(1);
  });

  it("leaves it off a rider's seat, which boards on the release alone", () => {
    refused(false, "rider");
    expect(screen.queryByRole("button", { name: "Mark signed on paper" })).toBeNull();
  });
});
