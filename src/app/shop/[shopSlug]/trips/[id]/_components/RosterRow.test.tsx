// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { PAPER_WAIVER_IDLE } from "@/lib/waivers/paper-waiver-form";
import { seatWaiverStanding } from "@/lib/waivers/waivers";
import { aReadinessRow } from "@/test/readiness-row";
import { aRosterEntry } from "@/test/roster";
import { renderStaff } from "@/test/staff-intl";
import { aWaiverRecord } from "@/test/waiver-record";
import { RosterRow, type RosterRowContext } from "./RosterRow";
import { rosterSeatWaiver, waiverControls } from "./roster-model";
import type {
  NitroxByBooking,
  ReadinessByBooking,
  RentalFitByBooking,
  RosterEntry,
  WaiverByBooking,
} from "./types";

afterEach(cleanup);

// A stateful result isolates whether the parent preserves the real send control's identity.
vi.mock("@/app/shop/[shopSlug]/_components/today/WaiverSendControl", async () => {
  const { useState } = await import("react");
  return {
    WaiverSendControl: ({ label }: { label: string }) => {
      const [done, setDone] = useState(false);
      return (
        <button type="button" onClick={() => setDone(true)}>
          {done ? "Copy link" : label}
        </button>
      );
    },
  };
});

const noop = () => {};
const t = staffTranslator("en-US");

const seat = aRosterEntry({
  checkedIn: false,
  booking: {
    id: "b-1",
    participantType: "diver",
    status: "booked",
    diveIntent: null,
    reEntryAsk: null,
    lastDivedBand: null,
    hotelPickupLocation: null,
    pickupTime: null,
    identityBookedAs: null,
  },
  person: {
    id: "p-1",
    fullName: "Asha Osei",
    email: "asha@example.com",
    dateOfBirth: null,
    emergencyContactName: "Ada Contact",
    emergencyContactPhone: "+1 555 0100",
  },
});

function contextFor(status: "ready" | "blocked"): RosterRowContext {
  const readinessRow = aReadinessRow({
    readiness: {
      status,
      blockers: status === "blocked" ? [{ code: "certification_missing", params: undefined }] : [],
    },
    paymentStatus: "paid",
    paymentProvider: null,
    advisories: [],
  });
  return {
    t,
    trip: {
      shopSlug: "blue-mantis",
      shopTimezone: "America/New_York",
      locale: "en-US",
      tripId: "trip-1",
      booked: 1,
      capacity: 12,
      tripDate: "2026-08-28",
      requiresPayment: false,
      paymentsConnected: false,
      cancellationDeadline: null,
      mayWriteOffPayment: false,
      canManageOrders: true,
    },
    rows: {
      roster: [seat],
      readinessByBooking: new Map([["b-1", readinessRow]]),
      waiverByBooking: new Map() as WaiverByBooking,
      textableBookings: new Set<string>(),
      helpRequestByBooking: new Map(),
      openOrderByBooking: new Map(),
      nextReminderAtByBooking: new Map(),
      rentalFitByBooking: new Map() as RentalFitByBooking,
      nitroxByBooking: new Map() as NitroxByBooking,
      notesByBooking: new Map(),
    },
    actions: {
      markRosterWaiverInPersonAction: async () => PAPER_WAIVER_IDLE,
      markPaymentAction: noop,
      previewPartyPaymentAction: noop,
      markPartyPaidAction: noop,
      removeBookingAction: noop,
      confirmIdentityAction: noop,
      splitIdentityAction: noop,
      repointIdentityAction: noop,
      addNoteAction: noop,
      deleteNoteAction: noop,
      saveEmergencyContactAction: noop,
    },
    arrival: undefined,
    record: false,
    sharedAdvisoryTexts: new Set(),
    waiverControls: waiverControls(t),
    refundEligible: false,
    signedToday: "2026-08-28",
    offersCreateOrder: false,
  };
}

describe("RosterRow", () => {
  it("lets staff record cash returned after the online part of a mixed payment was refunded", () => {
    const context = contextFor("blocked");
    context.trip.mayWriteOffPayment = true;
    context.trip.requiresPayment = true;
    context.rows.readinessByBooking = new Map([
      [
        "b-1",
        {
          ...context.rows.readinessByBooking.get("b-1"),
          paymentStatus: "partly_refunded",
          paymentProvider: "mixed",
        },
      ],
    ]) as ReadinessByBooking;
    context.rows.paymentMarksByBooking = new Map([
      [
        "b-1",
        {
          shopCurrency: "usd",
          paymentCurrency: "usd",
          onlineHeldCents: 0,
          balanceOwedCents: null,
          depositUnrecorded: false,
          seatPriceCents: null,
          mark: { amountCents: 7_000, currency: "usd", method: "cash", recordedByName: null },
        },
      ],
    ]);
    renderStaff(
      <ul>
        <RosterRow entry={seat} settled={false} context={context} />
      </ul>,
    );
    const select = screen.getByRole("combobox", { name: /payment status/i });
    expect(
      Array.from(select.querySelectorAll("option")).some((option) => option.value === "refunded"),
    ).toBe(true);
    fireEvent.change(select, { target: { value: "paid" } });
    expect(screen.getByLabelText(t("trips.roster.paymentAmountLabel"))).toHaveValue("");
  });

  it("offers the whole fare on a seat whose only payment was a rental, since part refunded online", () => {
    const context = contextFor("blocked");
    context.trip.requiresPayment = true;
    context.rows.readinessByBooking = new Map([
      [
        "b-1",
        {
          ...context.rows.readinessByBooking.get("b-1"),
          paymentStatus: "partly_refunded",
          paidOnlyExtras: true,
          paymentProvider: "stripe",
        },
      ],
    ]) as ReadinessByBooking;
    context.rows.paymentMarksByBooking = new Map([
      [
        "b-1",
        {
          shopCurrency: "usd",
          paidOnlyExtras: true,
          onlineHeldCents: 3_000,
          balanceOwedCents: 12_000,
          depositUnrecorded: false,
          seatPriceCents: 12_000,
          mark: null,
        },
      ],
    ]);
    renderStaff(
      <ul>
        <RosterRow entry={seat} settled={false} context={context} />
      </ul>,
    );
    fireEvent.change(screen.getByRole("combobox", { name: /payment status/i }), {
      target: { value: "paid" },
    });
    expect(screen.getByRole("textbox", { name: /^Amount received now/ })).toHaveValue("$120");
    expect(screen.getByTestId("payment-mark")).toHaveTextContent("$120.00");
  });

  it("tells staff a deposit's amount was never recorded instead of naming the whole price", () => {
    const context = contextFor("ready");
    context.trip.requiresPayment = true;
    context.rows.readinessByBooking = new Map([
      ["b-1", { ...context.rows.readinessByBooking.get("b-1"), paymentStatus: "deposit_paid" }],
    ]) as ReadinessByBooking;
    context.rows.paymentMarksByBooking = new Map([
      [
        "b-1",
        {
          shopCurrency: "usd",
          balanceOwedCents: null,
          depositUnrecorded: true,
          seatPriceCents: 12_000,
          mark: null,
        },
      ],
    ]);
    renderStaff(
      <ul>
        <RosterRow entry={seat} settled={false} context={context} />
      </ul>,
    );
    fireEvent.change(screen.getByRole("combobox", { name: /payment status/i }), {
      target: { value: "paid" },
    });
    expect(screen.getByTestId("payment-mark")).toHaveTextContent(
      t("trips.roster.paymentDepositUnrecorded"),
    );
    expect(screen.getByTestId("payment-mark")).not.toHaveTextContent("$120.00");
  });

  it("draws one seat as a deep-linkable list item under its diver's name", () => {
    const { container } = renderStaff(
      <ul>
        <RosterRow entry={seat} settled={false} context={contextFor("blocked")} />
      </ul>,
    );
    expect(container.querySelector("li#booking-b-1")).not.toBeNull();
    expect(screen.getAllByText("Asha Osei").length).toBeGreaterThan(0);
  });

  it("wears the drawn mark when filed under a settled group", () => {
    const { container } = renderStaff(
      <ul>
        <RosterRow entry={seat} settled context={contextFor("ready")} />
      </ul>,
    );
    expect(container.querySelector("#booking-b-1 summary svg")).not.toBeNull();
  });

  /**
   * **A finished departure's row is a record**: the blocked diver who did not sail is listed, not
   * chased.
   */
  it("in the record, names the diver and asks for nothing", () => {
    renderStaff(
      <ul>
        <RosterRow
          entry={seat}
          settled={false}
          context={{ ...contextFor("blocked"), record: true }}
        />
      </ul>,
    );
    expect(screen.getAllByText("Asha Osei").length).toBeGreaterThan(0);
    expect(screen.queryByText("Blocked")).toBeNull();
  });

  it("outside the record, still says Blocked", () => {
    renderStaff(
      <ul>
        <RosterRow entry={seat} settled={false} context={contextFor("blocked")} />
      </ul>,
    );
    expect(screen.getAllByText("Blocked").length).toBeGreaterThan(0);
  });
});

/**
 * The learning-materials tick (ADR 20261008-course-learning-materials): a capsule on the name line
 * while nobody has ticked it, and one form that posts the opposite of what is stored.
 */
describe("RosterRow learning materials", () => {
  function courseContext(over: { open?: boolean } = {}): RosterRowContext {
    const base = contextFor("ready");
    return {
      ...base,
      trip: { ...base.trip, courseHasMaterials: true, courseMaterialsOpen: over.open ?? true },
      actions: {
        ...base.actions,
        setCourseMaterialsDoneAction: noop,
        certifyDiverAction: noop,
      },
    };
  }
  const withTick = (at: Date | null) => ({
    ...seat,
    booking: { ...seat.booking, courseMaterialsDoneAt: at } as RosterEntry["booking"],
  });
  const doneField = (container: HTMLElement) =>
    container.querySelector<HTMLInputElement>('#booking-b-1 input[name="done"]')?.value;

  it("says who has not finished, and offers to mark it done", () => {
    const { container } = renderStaff(
      <ul>
        <RosterRow entry={withTick(null)} settled={false} context={courseContext()} />
      </ul>,
    );
    expect(screen.getAllByText("Materials not done").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Mark materials done" })).toBeInTheDocument();
    expect(doneField(container)).toBe("true");
    expect(
      container.querySelector<HTMLInputElement>('#booking-b-1 input[name="bookingId"]')?.value,
    ).toBe("b-1");
  });

  it("names the day it was ticked, and the same form takes it back", () => {
    const { container } = renderStaff(
      <ul>
        <RosterRow
          entry={withTick(new Date("2026-08-20T15:00:00Z"))}
          settled={false}
          context={courseContext()}
        />
      </ul>,
    );
    expect(screen.queryByText("Materials not done")).toBeNull();
    expect(screen.getByText(/Materials done · Thu,\sAug\s20/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark not done" })).toBeInTheDocument();
    expect(doneField(container)).toBe("false");
  });

  it("names who ticked it, read from the person's tick on any departure", () => {
    const context = courseContext();
    const { container } = renderStaff(
      <ul>
        <RosterRow
          entry={withTick(null)}
          settled={false}
          context={{
            ...context,
            rows: {
              ...context.rows,
              courseMaterialsDoneByPerson: new Map([
                [
                  "p-1",
                  { at: new Date("2026-08-20T15:00:00Z"), byPersonId: "s-1", byName: "Ana Ruiz" },
                ],
              ]),
            },
          }}
        />
      </ul>,
    );
    expect(screen.queryByText("Materials not done")).toBeNull();
    expect(screen.getByText(/Materials done · Thu,\sAug\s20 · Ana Ruiz/)).toBeInTheDocument();
    expect(doneField(container)).toBe("false");
  });

  it("drops the capsule once the session has ended, and keeps the tick", () => {
    const { container } = renderStaff(
      <ul>
        <RosterRow
          entry={withTick(null)}
          settled={false}
          context={courseContext({ open: false })}
        />
      </ul>,
    );
    expect(screen.queryByText("Materials not done")).toBeNull();
    expect(doneField(container)).toBe("true");
  });

  it("notes a missing tick beside Certify without blocking it", () => {
    renderStaff(
      <ul>
        <RosterRow entry={withTick(null)} settled={false} context={courseContext()} />
      </ul>,
    );
    expect(
      screen.getByText("Materials not marked done; check the agency’s record before certifying.", {
        selector: "p",
      }),
    ).toBeInTheDocument();
  });

  it("says nothing beside Certify once the materials are done", () => {
    const { container } = renderStaff(
      <ul>
        <RosterRow
          entry={withTick(new Date("2026-08-20T15:00:00Z"))}
          settled={false}
          context={courseContext()}
        />
      </ul>,
    );
    expect(container.textContent).not.toContain("Materials not marked done");
  });

  it("draws nothing for a course with no materials", () => {
    const base = contextFor("ready");
    const { container } = renderStaff(
      <ul>
        <RosterRow entry={withTick(null)} settled={false} context={base} />
      </ul>,
    );
    expect(screen.queryByText("Materials not done")).toBeNull();
    expect(doneField(container)).toBeUndefined();
  });
});

/**
 * **Mark the party paid** is drawn on a lead's seat only while two or more
 * seats of the party still owe money and none was paid online.
 */
describe("RosterRow party payment", () => {
  const friend = aRosterEntry({
    booking: { ...seat.booking, id: "b-2", partyLeadBookingId: "b-1" },
    person: { ...seat.person, id: "p-2", fullName: "Ada Osei" },
  });

  function partyContext(options: { friendOwes?: number | null; friendProvider?: string | null }) {
    const context = contextFor("ready");
    const row = (provider: string | null) =>
      aReadinessRow({
        readiness: { status: "ready", blockers: [] },
        paymentStatus: "unpaid",
        paymentProvider: provider,
        advisories: [],
      });
    const marks = (owed: number | null) => ({
      shopCurrency: "usd",
      balanceOwedCents: owed,
      depositUnrecorded: false,
      seatPriceCents: owed,
      mark: null,
    });
    context.trip.requiresPayment = true;
    context.rows.roster = [seat, friend];
    context.rows.readinessByBooking = new Map([
      ["b-1", row(null)],
      ["b-2", row(options.friendProvider ?? null)],
    ]);
    context.rows.paymentMarksByBooking = new Map([
      ["b-1", marks(12_000)],
      ["b-2", marks(options.friendOwes === undefined ? 12_000 : options.friendOwes)],
    ]);
    return context;
  }

  it("is offered on the lead's seat with the party's total", () => {
    renderStaff(
      <ul>
        <RosterRow entry={seat} settled={false} context={partyContext({})} />
      </ul>,
    );
    expect(screen.getByTestId("party-payment")).toBeInTheDocument();
    expect(
      screen.getByText("2 seats in this party still owe $240.00 together."),
    ).toBeInTheDocument();
  });

  it("is not offered on a party member's own seat", () => {
    renderStaff(
      <ul>
        <RosterRow entry={friend} settled={false} context={partyContext({})} />
      </ul>,
    );
    expect(screen.queryByTestId("party-payment")).toBeNull();
  });

  it("is not offered when only one seat owes, or when a seat that owes was paid online", () => {
    const { rerender } = renderStaff(
      <ul>
        <RosterRow entry={seat} settled={false} context={partyContext({ friendOwes: null })} />
      </ul>,
    );
    expect(screen.queryByTestId("party-payment")).toBeNull();
    rerender(
      <ul>
        <RosterRow
          entry={seat}
          settled={false}
          context={partyContext({ friendProvider: "stripe" })}
        />
      </ul>,
    );
    expect(screen.queryByTestId("party-payment")).toBeNull();
  });
});

describe("blockers and information", () => {
  it("preserves the send outcome when revalidation changes the waiver reason to pending", () => {
    const waiverContext = (code: "waiver_not_sent" | "waiver_pending") => {
      const context = contextFor("blocked");
      const existing = context.rows.readinessByBooking.get("b-1");
      if (!existing) throw new Error("missing readiness fixture");
      const release = code === "waiver_pending" ? aWaiverRecord({ status: "pending" }) : null;
      context.rows.readinessByBooking = new Map([
        [
          "b-1",
          {
            ...existing,
            readiness: { ...existing.readiness, blockers: [{ code }] },
            seatWaiver: rosterSeatWaiver(undefined, release),
          },
        ],
      ]);
      if (code === "waiver_pending")
        context.rows.waiverByBooking = new Map([
          [
            "b-1",
            {
              waiver: { status: "pending" },
            },
          ],
        ]) as WaiverByBooking;
      return context;
    };
    const { rerender } = renderStaff(
      <RosterRow entry={seat} settled={false} context={waiverContext("waiver_not_sent")} />,
    );
    fireEvent.click(screen.getByRole("button", { name: t("trips.roster.waiverSend") }));
    expect(screen.getByRole("button", { name: "Copy link" })).toBeVisible();
    rerender(<RosterRow entry={seat} settled={false} context={waiverContext("waiver_pending")} />);
    expect(screen.getByRole("button", { name: "Copy link" })).toBeVisible();
  });
  it("says nothing could be sent when a waiver is open and no email or text reaches them", () => {
    const context = contextFor("blocked");
    const existing = context.rows.readinessByBooking.get("b-1");
    if (!existing) throw new Error("missing readiness fixture");
    const openRelease = aWaiverRecord({ status: "pending" });
    context.rows.readinessByBooking = new Map([
      [
        "b-1",
        {
          ...existing,
          readiness: { ...existing.readiness, blockers: [{ code: "waiver_pending" }] },
          seatWaiver: seatWaiverStanding({
            effective: openRelease,
            own: openRelease,
            releaseLapse: null,
            guardianMissing: false,
            ownLapsed: false,
          }),
        },
      ],
    ]);
    const unreachable = {
      ...seat,
      person: { ...seat.person, email: null, phone: null },
    };
    context.rows.waiverByBooking = new Map([
      ["b-1", { waiver: { status: "pending" } }],
    ]) as WaiverByBooking;
    renderStaff(<RosterRow entry={unreachable} settled={false} context={context} />);
    expect(screen.getByText(t("trips.roster.waiverNothingSent"))).toBeVisible();
    // Its control sends (and so hands over the link to copy); it never says "sent".
    expect(screen.getByRole("button", { name: t("trips.roster.waiverSend") })).toBeVisible();
    expect(screen.queryByText(t("trips.roster.waiverSent"))).toBeNull();
    cleanup();
    renderStaff(<RosterRow entry={seat} settled={false} context={context} />);
    expect(screen.queryByText(t("trips.roster.waiverNothingSent"))).toBeNull();
    expect(screen.getByText(t("trips.roster.waiverSent"))).toBeVisible();
  });
  it("offers a solo seat nobody can reach the counter QR, and a reachable one none (issue 3984)", () => {
    const unsent = () => {
      const context = contextFor("blocked");
      const existing = context.rows.readinessByBooking.get("b-1");
      if (!existing) throw new Error("missing readiness fixture");
      context.rows.readinessByBooking = new Map([
        [
          "b-1",
          {
            ...existing,
            readiness: { ...existing.readiness, blockers: [{ code: "waiver_not_sent" }] },
          },
        ],
      ]);
      return context;
    };
    const unreachable = {
      ...seat,
      person: { ...seat.person, email: null, phone: null },
    };
    renderStaff(<RosterRow entry={unreachable} settled={false} context={unsent()} />);
    const counter = screen.getByRole("link", { name: t("trips.partyWaiverQueue.counter") });
    expect(counter.getAttribute("href")).toMatch(/\/party\/b-1\/waivers$/);
    cleanup();
    renderStaff(<RosterRow entry={seat} settled={false} context={unsent()} />);
    expect(screen.queryByRole("link", { name: t("trips.partyWaiverQueue.counter") })).toBeNull();
    cleanup();
    // Referred at the counter: the way back to the queue, where the desk
    // prints the physician form, stays.
    const referred = unsent();
    const existing = referred.rows.readinessByBooking.get("b-1");
    if (!existing) throw new Error("missing readiness fixture");
    const referral = aWaiverRecord({
      status: "medical_review",
      completedAt: new Date("2026-08-28T10:00:00Z"),
    });
    referred.rows.readinessByBooking = new Map([
      [
        "b-1",
        {
          ...existing,
          readiness: { ...existing.readiness, blockers: [{ code: "medical_review" }] },
          seatWaiver: rosterSeatWaiver(undefined, referral),
        },
      ],
    ]);
    referred.rows.waiverByBooking = new Map([
      [
        "b-1",
        { waiver: { status: "medical_review", completedAt: new Date("2026-08-28T10:00:00Z") } },
      ],
    ]) as WaiverByBooking;
    renderStaff(<RosterRow entry={unreachable} settled={false} context={referred} />);
    expect(
      screen.getByRole("link", { name: t("trips.partyWaiverQueue.counter") }).getAttribute("href"),
    ).toMatch(/\/party\/b-1\/waivers$/);
  });
  it("offers the counter QR to a number no text can reach, and none to one it can (issue 4039)", () => {
    const context = contextFor("blocked");
    const existing = context.rows.readinessByBooking.get("b-1");
    if (!existing) throw new Error("missing readiness fixture");
    context.rows.readinessByBooking = new Map([
      [
        "b-1",
        {
          ...existing,
          readiness: { ...existing.readiness, blockers: [{ code: "waiver_not_sent" }] },
        },
      ],
    ]);
    const phoneOnly = {
      ...seat,
      person: {
        ...seat.person,
        email: null,
        phone: "+13055550188",
      },
    };
    // No SMS at the shop, or the number sent STOP: not in the textable set.
    renderStaff(<RosterRow entry={phoneOnly} settled={false} context={context} />);
    expect(
      screen.getByRole("link", { name: t("trips.partyWaiverQueue.counter") }).getAttribute("href"),
    ).toMatch(/\/party\/b-1\/waivers$/);
    cleanup();
    context.rows.textableBookings = new Set(["b-1"]);
    renderStaff(<RosterRow entry={phoneOnly} settled={false} context={context} />);
    expect(screen.queryByRole("link", { name: t("trips.partyWaiverQueue.counter") })).toBeNull();
  });
  it("keeps a certification remedy beside the blocker outside the guest-details fold", () => {
    const { container } = renderStaff(
      <ul>
        <RosterRow entry={seat} settled={false} context={contextFor("blocked")} />
      </ul>,
    );
    const remedy = screen.getByRole("link", { name: t("trips.roster.reviewCertificationsLink") });
    expect(remedy.closest("details")).toBeNull();
    expect(remedy).toHaveAttribute("href", "/shop/blue-mantis/divers/p-1#cards");
    expect(container.querySelectorAll('a[href$="#cards"]')).toHaveLength(1);
    expect(screen.getByText(t("trips.roster.cannotBoard"))).toBeInTheDocument();
  });
  it("does not call missing optional contact information a boarding blocker", () => {
    const context = contextFor("ready");
    context.rows.waiverByBooking = new Map([
      ["b-1", { waiver: { status: "completed", completedAt: new Date("2026-08-28T10:00:00Z") } }],
    ]) as WaiverByBooking;
    const contactMissing = {
      ...seat,
      person: { ...seat.person, emergencyContactName: null, emergencyContactPhone: null },
    };
    renderStaff(
      <ul>
        <RosterRow entry={contactMissing} settled={false} context={context} />
      </ul>,
    );
    expect(screen.queryByText(t("trips.roster.cannotBoard"))).toBeNull();
    expect(screen.getAllByText(t("trips.roster.informationAndPreparation")).length).toBeGreaterThan(
      0,
    );
  });
});

describe("compact arrivals (issue 3141)", () => {
  it("keeps an actual late-arrival line and the desk's tap outside the details", () => {
    const context = contextFor("ready");
    context.arrival = {
      controls: new Map([
        [
          "b-1",
          <button type="button" key="check">
            Check in
          </button>,
        ],
      ]),
      below: new Map([["b-1", <p key="late">Running late since 7:10</p>]]),
      boarded: new Set(),
    };
    renderStaff(<RosterRow entry={seat} settled context={context} />);
    expect(screen.getByText("Running late since 7:10").closest("details")).toBeNull();
    expect(screen.getByRole("button", { name: "Check in" }).closest("details")).toBeNull();
  });
});
