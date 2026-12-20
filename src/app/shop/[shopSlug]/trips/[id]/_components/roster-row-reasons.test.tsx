// @vitest-environment jsdom

import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { aSpecialtyCard } from "@/test/cards";
import { aReadinessRow, type ReadinessRow } from "@/test/readiness-row";
import { rowReasonLines } from "./roster-row-reasons";
import {
  entry,
  fixtures,
  readinessRow,
  renderRoster,
  seatFacts,
  signedRelease,
  signedWaiver,
} from "./roster-test-fixtures";
import type { ReadinessByBooking, RentalFitByBooking, WaiverByBooking } from "./types";

afterEach(cleanup);

/**
 * A drysuit is the one rental that changes how a diver ascends, and DiveDay already records who
 * holds the specialty — so the roster says when the suit and the card have come apart. Never a
 * gate: the sentence is warning tone beside the depth advisory, and
 * `src/lib/safety/drysuit-card.test.ts` pins that readiness cannot see it.
 */
describe("a diver in a drysuit with no drysuit card", () => {
  const diver = entry("d", "Ines Kowalski");
  const drysuitFit = (rentsDrysuit: boolean, divesDry = rentsDrysuit) =>
    new Map([
      [
        "d",
        {
          rentsDrysuit,
          divesDry,
          drysuitSize: rentsDrysuit ? "ML" : null,
          rentsBcd: false,
          rentsRegulator: false,
          rentsWetsuit: false,
          rentsMask: false,
          rentsFins: false,
          rentsWeights: false,
          rentsDiveComputer: false,
          rentsGopro: false,
          rentsHood: false,
          rentsGloves: false,
          rentsTorch: false,
          rentsSmb: false,
          bcdSize: null,
          wetsuitSize: null,
          bootSize: null,
          finSize: null,
          weightPreference: null,
          needsStaffFitAt: null,
          needsStaffFitNote: null,
        },
      ],
    ]) as unknown as RentalFitByBooking;

  const withCards = (cards: ReadinessRow["specialtyCertifications"]) =>
    new Map([["d", aReadinessRow({ ...readinessRow("ready"), specialtyCertifications: cards })]]);

  const waivers = new Map([["d", signedWaiver]]) as WaiverByBooking;

  it("names the gap, and says in the sentence that nothing is blocked", () => {
    renderRoster({
      roster: [diver],
      readiness: withCards([]),
      waivers,
      rentalFit: drysuitFit(true),
    });

    expect(
      screen.getByText(
        "Dives dry with no drysuit certification on file. Not a block: ask about their drysuit experience (if you have seen them dive dry, record it on their record), or plan an orientation before the first dive.",
      ),
    ).toBeInTheDocument();
    // The advisory is not a blocker, so the seat is still cleared.
    expect(screen.queryByText("Blocked")).toBeNull();
  });

  it("names it for a diver in their own suit, who rents none from us (H-20260916-rental-fit-describe-shop)", () => {
    // Most drysuit divers own the suit.
    renderRoster({
      roster: [diver],
      readiness: withCards([]),
      waivers,
      rentalFit: drysuitFit(false, true),
    });

    expect(screen.getByText(/^Dives dry with no drysuit certification on file/)).toBeVisible();
  });

  it("says nothing when the diver holds the card", () => {
    renderRoster({
      roster: [diver],
      readiness: withCards([
        aSpecialtyCard({
          specialty: "drysuit",
          status: "verified",
          reviewedAt: new Date("2026-06-02T12:00:00Z"),
          reviewedByPersonId: "staff-1",
        }),
      ]),
      waivers,
      rentalFit: drysuitFit(true),
    });

    expect(screen.queryByText(/drysuit certification/)).toBeNull();
  });

  it("says nothing about a diver who is not in one", () => {
    renderRoster({
      roster: [diver],
      readiness: withCards([]),
      waivers,
      rentalFit: drysuitFit(false),
    });

    expect(screen.queryByText(/drysuit certification/)).toBeNull();
  });
});

/**
 * **A missing emergency contact is said once, under the name**. The sentence is one of the row's
 * reason lines; the form waits behind the row under its own "Add emergency contact".
 */
describe("the missing emergency contact line", () => {
  it("states the gap under the name and keeps the form behind the row", () => {
    renderRoster({
      ...fixtures,
      roster: [entry("e", "Noor Haddad", { emergencyContactName: "", emergencyContactPhone: "" })],
      readiness: new Map([["e", readinessRow("ready")]]) as ReadinessByBooking,
      waivers: new Map([["e", signedWaiver]]) as WaiverByBooking,
    });

    expect(screen.getByText("Emergency contact · Not on file")).toBeVisible();
    expect(screen.getAllByText("Emergency contact · Not on file")).toHaveLength(1);
    const remedy = screen.getByRole("link", { name: "Add emergency contact" });
    expect(remedy).toBeVisible();
    // The fix points at the contact form among the opened guest's facts.
    expect(remedy).toHaveAttribute("href", "#guest-contact-e");
    expect(document.getElementById("guest-contact-e")).not.toBeNull();
  });
});

/**
 * **A new release can clear a diver a physician refused, and the row says so**
 * (Aaron, 2026-10-07, issue #2158: "allow a waiver without, but show a warning
 * that a previous waiver had a physician say no (with link)").
 */
describe("an earlier physician refusal under a cleared release", () => {
  const refusedRow = (status: "ready" | "blocked" = "ready") =>
    aReadinessRow({
      ...readinessRow(status),
      ...signedRelease,
      overriddenRefusal: {
        recordId: "w-refused",
        personId: "p-r",
        at: new Date("2026-08-01T15:00:00Z"),
      },
    });

  it("reads the Ready seat as standing on its signed release", () => {
    const seat = seatFacts(entry("r", "Noor Haddad"), {
      ...fixtures,
      readiness: new Map([["r", refusedRow()]]) as ReadinessByBooking,
      waivers: new Map([["r", signedWaiver]]) as WaiverByBooking,
    });
    expect(seat.readiness?.status).toBe("ready");
    expect(seat.waiverStatus).toBe("signed");
  });

  it("warns in the open on a Ready row, with a link to the refused record", () => {
    renderRoster({
      ...fixtures,
      roster: [entry("r", "Noor Haddad")],
      readiness: new Map([["r", refusedRow()]]) as ReadinessByBooking,
      waivers: new Map([["r", signedWaiver]]) as WaiverByBooking,
    });

    const line = screen.getByText(/A physician did not clear this person on/);
    expect(line).toBeVisible();
    expect(line.textContent).toMatch(/Aug\s1, 2026 \(earlier waiver\)/);
    const link = within(line.closest("li") as HTMLElement).getByRole("link", {
      name: "View the physician’s decision",
    });
    expect(link).toHaveAttribute("href", "/shop/blue-mantis/divers/p-r/waivers/w-refused");
  });

  it("names the physician's evaluation day, not the day the answer was recorded", () => {
    const seat = seatFacts(entry("x", "Priya Sharma"), {
      readiness: new Map([["x", readinessRow("ready")]]) as ReadinessByBooking,
      waivers: new Map([["x", signedWaiver]]) as WaiverByBooking,
    });
    const { reasonLines } = rowReasonLines({
      ...seat,
      recencyText: null,
      linkAction: "",
      medicalActions: null,
      earlierRefusal: {
        recordId: "w-refused",
        personId: "person-x",
        at: new Date("2026-07-21T15:00:00.000Z"),
        evaluatedOn: "2026-07-20",
      },
      earlierReferral: null,
      moreHoldsBehindConfirmation: false,
    });
    const line = reasonLines.find((reason) => reason.key === "earlier-refusal");
    expect(line?.text).toMatch(/Jul\s20, 2026 \(earlier waiver\)/);
  });

  it("says nothing on a held seat: the refusal is the matched person's history", () => {
    const held = entry("r", "Noor Haddad", { identityBookedAs: "Noor H." });
    (held.booking as { identityUnconfirmedAt: Date | null }).identityUnconfirmedAt = new Date(
      "2026-08-20T15:00:00Z",
    );
    renderRoster({
      ...fixtures,
      roster: [held],
      readiness: new Map([["r", refusedRow("blocked")]]) as ReadinessByBooking,
      waivers: new Map([["r", signedWaiver]]) as WaiverByBooking,
    });
    expect(screen.queryByText(/A physician did not clear this person on/)).toBeNull();
  });
});

/**
 * **A clean release over a referral no physician answered: the seat clears, and the row warns with
 * a link back** (amending H-20261007-after-physician-says-no).
 */
describe("an unanswered referral under a cleared release", () => {
  const referredRow = (status: "ready" | "blocked" = "ready") =>
    aReadinessRow({
      ...readinessRow(status),
      ...signedRelease,
      overriddenReferralAt: new Date("2026-08-01T15:00:00Z"),
      overriddenReferral: {
        recordId: "w-referred",
        personId: "p-r",
        at: new Date("2026-08-01T15:00:00Z"),
      },
    });

  it("warns in the open on a Ready row, with a link to the referral", () => {
    renderRoster({
      ...fixtures,
      roster: [entry("r", "Noor Haddad")],
      readiness: new Map([["r", referredRow()]]) as ReadinessByBooking,
      waivers: new Map([["r", signedWaiver]]) as WaiverByBooking,
    });

    // Ready, not blocked: the override stands.
    expect(screen.getByRole("button", { name: "Noor Haddad" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.queryByRole("region", { name: "Before boarding" })).toBeNull();
    const line = screen.getByText(/Referred to a physician on/);
    expect(line).toBeVisible();
    expect(line.textContent).toMatch(/Aug\s1; re-signed with no physician clearance on file/);
    const link = within(line.closest("li") as HTMLElement).getByRole("link", {
      name: "View the referral",
    });
    expect(link).toHaveAttribute("href", "/shop/blue-mantis/divers/p-r/waivers/w-referred");
  });

  it("says nothing on a held seat: the referral is the matched person's history", () => {
    const held = entry("r", "Noor Haddad", { identityBookedAs: "Noor H." });
    (held.booking as { identityUnconfirmedAt: Date | null }).identityUnconfirmedAt = new Date(
      "2026-08-20T15:00:00Z",
    );
    renderRoster({
      ...fixtures,
      roster: [held],
      readiness: new Map([["r", referredRow("blocked")]]) as ReadinessByBooking,
      waivers: new Map([["r", signedWaiver]]) as WaiverByBooking,
    });
    expect(screen.queryByText(/Referred to a physician on/)).toBeNull();
  });
});

/**
 * `rowReasonLines` reads the seat's facts and six doors `rowNotices` drew; the
 * test hands it those six as empty instead of running the builder before it.
 */
describe("rowReasonLines, from the seat's facts and six empty doors", () => {
  const notices = {
    recencyText: null,
    linkAction: "",
    medicalActions: null,
    earlierRefusal: null,
    earlierReferral: null,
    moreHoldsBehindConfirmation: false,
  };

  it("says a blocker as a danger line", () => {
    const seat = seatFacts(entry("x", "Asha Osei"), {
      readiness: new Map([
        ["x", readinessRow("blocked", [{ code: "certification_missing", params: undefined }])],
      ]) as ReadinessByBooking,
      waivers: new Map([["x", signedWaiver]]) as WaiverByBooking,
    });
    const { reasonLines } = rowReasonLines({ ...seat, ...notices });
    expect(reasonLines.length).toBeGreaterThan(0);
    expect(reasonLines[0]?.tone).toBe("danger");
  });

  it("says nothing for a ready, paid, signed seat", () => {
    const seat = seatFacts(entry("x", "Rene Marsh"), {
      readiness: new Map([["x", readinessRow("ready")]]) as ReadinessByBooking,
      waivers: new Map([["x", signedWaiver]]) as WaiverByBooking,
    });
    expect(rowReasonLines({ ...seat, ...notices }).reasonLines).toEqual([]);
  });
});
