// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { ReadinessBlockerCode } from "@/lib/boarding/readiness";
import type { ReadinessRow } from "@/test/readiness-row";
import { aBooking } from "@/test/roster";
import { aRefusedRelease, aSeatReadiness } from "@/test/seat-readiness";
import { renderStaff } from "@/test/staff-intl";
import { aTripRequirement } from "@/test/trip-requirement";
import { entry, renderRoster, seatFacts } from "./roster.test-support";
import { rowOutstanding } from "./roster-row-outstanding";

const staff = staffTranslator("en-US");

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
    const blockers: ReadinessBlockerCode[] = paymentStatus === "unpaid" ? ["payment_due"] : [];
    if (options.held) {
      blockers.push("identity_unconfirmed");
      seat.booking.identityUnconfirmedAt = new Date("2026-10-01T12:00:00Z");
    }
    return renderRoster({
      roster: [seat],
      readiness: new Map([["k", aSeatReadiness(blockers)]]),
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

  it.each([
    [false, "Payment: Deposit paid · Marked paid at the counter"],
    [true, "Payment: Extras paid"],
  ])(
    "names a counter payment as the fare's only when it was (extras only: %s)",
    (paidOnlyExtras, line) => {
      const seat = seatFacts(entry("o", "Rene Marsh"), {
        readiness: new Map([
          [
            "o",
            aSeatReadiness(paidOnlyExtras ? ["payment_due"] : [], {
              requirement: aTripRequirement({ requiresPayment: true }),
              paymentStatus: "deposit_paid",
              paidOnlyExtras,
            }),
          ],
        ]),
        requiresPayment: true,
      });
      const { paymentRemedy } = rowOutstanding({
        ...seat,
        ...drawn,
        paymentSource: "Marked paid at the counter",
      });
      renderStaff(<div>{paymentRemedy}</div>);
      expect(screen.getByText(/^Payment:/)).toHaveTextContent(line);
      expect(screen.queryAllByText(/Marked paid/)).toHaveLength(paidOnlyExtras ? 0 : 1);
    },
  );

  it("has no work for a ready seat on a trip that takes no payment", () => {
    const seat = seatFacts(entry("o", "Rene Marsh"), {
      readiness: new Map([["o", aSeatReadiness()]]),
    });
    expect(rowOutstanding({ ...seat, ...drawn }).hasWork).toBe(false);
  });

  it("keeps the party waiver entry on a fully signed seat", () => {
    const seat = seatFacts(entry("o", "Rene Marsh"), {
      readiness: new Map([["o", aSeatReadiness()]]),
    });
    expect(rowOutstanding({ ...seat, ...drawn, partyLeadId: "lead" }).hasWork).toBe(true);
  });

  it("has work once the trip takes payment, so the control stays put either way", () => {
    const seat = seatFacts(entry("o", "Rene Marsh"), {
      readiness: new Map([["o", aSeatReadiness()]]),
      requiresPayment: true,
    });
    expect(rowOutstanding({ ...seat, ...drawn }).hasWork).toBe(true);
  });

  it("has work when the desk set a line aside", () => {
    const seat = seatFacts(entry("o", "Rene Marsh"), {
      readiness: new Map([["o", aSeatReadiness()]]),
    });
    const deskPrivateLines: Parameters<typeof rowOutstanding>[0]["deskPrivateLines"] = [
      { key: "recency", text: "Last dived long ago", tone: "warning" },
    ];
    expect(rowOutstanding({ ...seat, ...drawn, deskPrivateLines }).hasWork).toBe(true);
  });
});

describe("a seat a physician refused", () => {
  const seatOf = (readiness: ReadinessRow, participantType: "diver" | "rider" = "diver") =>
    renderRoster({
      roster: [entry("r", "Rae Quill", { participantType })],
      readiness: new Map([["r", readiness]]),
    });

  it("offers any staffer the paper form, which clears the diver", () => {
    seatOf(aSeatReadiness(["medical_not_cleared"]));
    expect(
      screen.getByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
    ).toBeVisible();
  });

  it("offers it once, beside the fresh link, after the refusal is retired", () => {
    seatOf(
      aSeatReadiness(["medical_not_cleared"], {
        waiver: aRefusedRelease({ supersededAt: new Date("2026-08-23T15:00:00Z") }),
        bookingWaiver: null,
      }),
    );
    expect(
      screen.getAllByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
    ).toHaveLength(1);
  });

  it("leaves it off a rider's seat, which boards on the release alone", () => {
    const readiness = aSeatReadiness([], {
      booking: aBooking({ participantType: "rider" }),
      waiver: aRefusedRelease(),
      riderMedicalHold: {
        kind: "not_cleared",
        at: new Date("2026-08-22T15:00:00Z"),
        evaluatedOn: "2026-08-21",
      },
    });
    expect(readiness.seatWaiver.standing).toBe("medical_not_cleared");
    seatOf(readiness, "rider");
    expect(
      screen.queryByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
    ).toBeNull();
  });
});

describe("a course seat's lines, worded by the row", () => {
  const at = new Date("2026-08-05T15:00:00Z");
  const drawCourse = (given: NonNullable<Parameters<typeof renderRoster>[0]["given"]>) => {
    const student = entry("s", "Rene Marsh");
    Object.assign(student.booking, { referredInAt: at, referralFormAt: at });
    return renderRoster({
      roster: [student],
      readiness: new Map([["s", aSeatReadiness()]]),
      certifyDefaultLevel: "open_water",
      given,
    });
  };

  it("dates the referral, the issued card and the paper already collected", () => {
    const t = staffTranslator("en-US");
    drawCourse({
      rows: {
        issuedCardByPerson: new Map([
          [
            "p-s",
            {
              kind: "level",
              certificationId: "c1",
              agency: "other",
              issuedAt: at,
              processedAt: at,
              sessionEndsAt: at,
              processing: null,
            },
          ],
        ]),
      },
      actions: { referralStudentAction: () => {}, markCardProcessedAction: () => {} },
    });
    const referral = screen.getByTestId("referral-student");
    expect(referral).toHaveTextContent(t("trips.roster.referralLine", { date: "Wed, Aug 5" }));
    expect(referral).toHaveTextContent(t("trips.roster.referralPaperForm"));
    expect(referral).toHaveTextContent(t("trips.roster.referralPaperRecord"));
    expect(referral).toHaveTextContent(
      t("trips.roster.referralCollectedLine", { date: "Wed, Aug 5" }),
    );
    expect(
      screen.getByText(
        t("trips.roster.processedLine", {
          agency: t("trips.roster.processedAgencyUnnamed"),
          date: "Wed, Aug 5",
        }),
      ),
    ).toBeInTheDocument();
  });

  it.each([
    "certifyDiverAction",
    "saveCourseNextStepAction",
    "setCourseMaterialsDoneAction",
    "setCourseStepDoneAction",
    "setElearningCodeAction",
  ] as const)("has work when the session offers %s", (name) => {
    const seat = seatFacts(entry("s", "Rene Marsh"), {
      readiness: new Map([["s", aSeatReadiness()]]),
      given: { actions: { [name]: () => {} } },
    });
    const drawn = {
      identityContact: null,
      packageNote: null,
      deskPrivateLines: [],
      textable: false,
    };
    expect(rowOutstanding({ ...seat, ...drawn }).hasWork).toBe(true);
  });
});
