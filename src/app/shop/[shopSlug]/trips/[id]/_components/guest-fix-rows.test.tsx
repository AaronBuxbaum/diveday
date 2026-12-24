// @vitest-environment jsdom

import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TodayHelpRequest } from "@/features/messages/help-requests";
import { staffTranslator } from "@/i18n/staff-messages";
import { aRentalFit } from "@/test/diver-profile";
import { instance } from "@/test/narrow";
import { aSeatReadiness, aSignedRelease } from "@/test/seat-readiness";
import {
  entry,
  openGuestMenu,
  type RosterFixtureOptions,
  renderRoster,
} from "./roster.test-support";

afterEach(cleanup);

const t = staffTranslator("en-US");
const at = new Date("2026-08-20T12:00:00Z");
const fits = (...ids: string[]) => new Map(ids.map((id) => [id, aRentalFit({ fitStatedAt: at })]));
const draw = (options: RosterFixtureOptions) =>
  renderRoster({ selectedBookingId: null, ...options }).container;
const guestRow = (container: HTMLElement, id: string) =>
  instance(container.querySelector(`[data-guest-open="${id}"]`)?.closest("li"), HTMLElement);

const helpRequest = (over: Partial<TodayHelpRequest> = {}): TodayHelpRequest => ({
  id: "help-1",
  shopId: "shop-1",
  bookingId: "a",
  tripId: "trip-1",
  kind: "carry_gear",
  status: "requested",
  revision: 1,
  helperPersonId: null,
  helperPersonName: null,
  crew: [{ personId: "c1", fullName: "Ana Ruiz" }],
  meetingInstructions: null,
  personName: "Asha Osei",
  tripTitle: "Two-tank reef",
  startsAt: at,
  createdAt: at,
  acknowledgedAt: null,
  handledAt: null,
  ...over,
});

describe("the one fix beside each guest", () => {
  it("offers one send for every guest still to be asked, only when a link reaches each", () => {
    const roster = [entry("a", "Asha Osei"), entry("b", "Rene Marsh")];
    const readiness = new Map(
      ["a", "b"].map((id) => [id, aSeatReadiness(["waiver_not_sent"])] as const),
    );
    const name = t("trips.fixList.askAll", { count: 2 });
    draw({ roster, readiness, rentalFit: fits("a", "b"), phase: "ready" });
    expect(screen.getByRole("button", { name })).toBeVisible();
    cleanup();
    const unreachable = entry("b", "Rene Marsh");
    Object.assign(unreachable.person, { email: null });
    draw({
      roster: [entry("a", "Asha Osei"), unreachable],
      readiness,
      rentalFit: fits("a", "b"),
      phase: "ready",
    });
    expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("names the money owed, and hands over the pay link when there is an invoice", () => {
    const options = (rows: NonNullable<RosterFixtureOptions["given"]>["rows"]) => ({
      roster: [entry("a", "Asha Osei")],
      readiness: new Map([["a", aSeatReadiness(["payment_due"])]]),
      rentalFit: fits("a"),
      requiresPayment: true,
      phase: "ready" as const,
      given: {
        rows: {
          paymentMarksByBooking: new Map([
            [
              "a",
              {
                shopCurrency: "usd",
                balanceOwedCents: 9500,
                depositUnrecorded: false,
                seatPriceCents: 9500,
                mark: null,
              },
            ],
          ]),
          ...rows,
        },
      },
    });
    const plain = guestRow(draw(options({})), "a");
    expect(plain).toHaveTextContent(
      t("trips.fixList.reason.paymentDueAmount", { amount: "$95.00" }),
    );
    expect(plain).toHaveTextContent(t("trips.fixList.remedy.takeAmount", { amount: "$95.00" }));
    const without = plain.querySelectorAll("button, a").length;
    cleanup();
    const invoiced = guestRow(
      draw(
        options({
          openOrderByBooking: new Map([
            ["a", { id: "order-1", hostedInvoiceUrl: "https://pay.example/1" }],
          ]),
        }),
      ),
      "a",
    );
    expect(invoiced.querySelectorAll("button, a").length).toBeGreaterThan(without);
  });

  it("says what a guest asked a hand with, and offers the crew", () => {
    const row = guestRow(
      draw({
        roster: [entry("a", "Asha Osei")],
        readiness: new Map([["a", aSeatReadiness()]]),
        rentalFit: fits("a"),
        phase: "ready",
        given: { rows: { helpRequestByBooking: new Map([["a", helpRequest()]]) } },
      }),
      "a",
    );
    expect(row).toHaveTextContent(t("trips.fixList.help.carryGear"));
    expect(row.querySelector("button:not([data-guest-open])")).not.toBeNull();
  });

  it("offers a call the day before for what the desk cannot fix, and not at Check-in", () => {
    const guest = entry("a", "Asha Osei");
    Object.assign(guest.person, { phone: "+15550100" });
    const options = { roster: [guest], readiness: new Map([["a", aSeatReadiness()]]) };
    const call = t("trips.fixList.remedy.call", { name: "Asha" });
    const row = guestRow(draw({ ...options, phase: "ready" }), "a");
    expect(within(row).getByRole("link", { name: call })).toHaveAttribute("href", "tel:+15550100");
    cleanup();
    draw({
      ...options,
      phase: "checkin",
      arrival: { controls: new Map(), below: new Map(), boarded: new Set() },
    });
    expect(screen.queryByRole("link", { name: call })).toBeNull();
  });

  it("folds who is not here and who was turned away under their own words", () => {
    const released = (id: string, name: string, turnedAwayAt: Date | null) => {
      const guest = entry(id, name);
      Object.assign(guest.booking, { status: "no_show", turnedAwayAt });
      return guest;
    };
    const container = draw({
      roster: [released("a", "Asha Osei", null), released("b", "Rene Marsh", at)],
      readiness: new Map(["a", "b"].map((id) => [id, aSeatReadiness()] as const)),
      phase: "checkin",
      arrival: { controls: new Map(), below: new Map(), boarded: new Set() },
    });
    expect(container).toHaveTextContent(
      new RegExp(`${t("trips.fixList.groups.notHere")}.*Asha Osei`),
    );
    expect(container).toHaveTextContent(
      new RegExp(`${t("trips.fixList.groups.turnedAway")}.*Rene Marsh`),
    );
  });
});

describe("the opened guest's facts on file", () => {
  it("says the card, how the release was signed, who co-signed and the last dive", () => {
    const minor = entry("a", "Asha Osei", { dateOfBirth: "2014-01-01" });
    Object.assign(minor.booking, { lastDivedBand: "this_season" });
    const waiver = aSignedRelease({
      completedAt: at,
      signatureMethod: "in_person_attested",
      guardianSignedAt: at,
      guardianName: "Efua Osei",
      guardianRelationship: "parent",
    });
    const { container } = renderRoster({
      roster: [minor],
      readiness: new Map([["a", aSeatReadiness([], { waiver })]]),
      rentalFit: fits("a"),
      given: { rows: { nitroxByBooking: new Map([["a", { requested: true, approved: true }]]) } },
    });
    const facts = instance(container.querySelector("[data-guest-facts]"), HTMLElement);
    expect(facts).toHaveTextContent(t("trips.fixList.facts.noCard"));
    expect(facts).toHaveTextContent("Efua Osei");
    expect(facts).toHaveTextContent(/Aug 20/);
    expect(facts).toHaveTextContent(t("trips.roster.nitroxApproved"));
    expect(facts).toHaveTextContent(t("trips.fixList.facts.lastDive"));
  });

  it("puts the desk's own acts in the menu, each opening its sheet", () => {
    const { container } = renderRoster({
      roster: [entry("a", "Asha Osei")],
      readiness: new Map([["a", aSeatReadiness()]]),
      arrival: {
        controls: new Map(),
        below: new Map(),
        boarded: new Set(),
        acts: new Map([["a", [{ key: "notHere", label: "Not here", sheet: <p>Release it?</p> }]]]),
      },
    });
    expect(container.querySelector('[data-guest-sheet="notHere"]')).toHaveTextContent(
      "Release it?",
    );
    expect(openGuestMenu()).toHaveTextContent("Not here");
  });
});
