// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { aDiverProfile, aSignedWaiver } from "@/test/diver-profile";
import { aMedicalWaiverMark } from "@/test/manifest";
import { instance } from "@/test/narrow";
import type { DiverProfile } from "./shared";
import { WaiverGroup } from "./WaiverGroup";

const staff = staffTranslator("en-US");

// Both server actions this group reaches for drag better-auth (and with it the
// whole Next server runtime) in behind them; this suite is about which controls
// the group offers, so they are stubbed rather than booted.
vi.mock("../waiver-actions", () => ({
  markWaiverInPersonAction: vi.fn(),
  recordMedicalClearanceAction: vi.fn(),
  rejectDiverMedicalFormAction: vi.fn(),
}));
vi.mock("@/app/actions/held-sends", () => ({
  holdSendAction: vi.fn(),
  undoHeldSendAction: vi.fn(),
  releaseHeldSendAction: vi.fn(),
}));

function diver(overrides: {
  email?: string | null;
  phone?: string | null;
  waiver?: DiverProfile["waiver"];
  waiverRequest?: DiverProfile["waiverRequest"];
  waiverChannels?: Partial<DiverProfile["waiverChannels"]>;
  waiverSealFailed?: boolean;
}): DiverProfile {
  return aDiverProfile({
    person: {
      id: "person-1",
      fullName: "Priya Sharma",
      email: overrides.email ?? null,
      phone: overrides.phone ?? null,
    },
    waiver: overrides.waiver ?? { state: "none" },
    waiverRequest: overrides.waiverRequest ?? "not_sent",
    waiverSealFailed: overrides.waiverSealFailed ?? false,
    waiverChannels: {
      email: "unknown",
      sms: "unknown",
      link: "unknown",
      ...overrides.waiverChannels,
    },
  });
}

function renderCard(
  profile: DiverProfile,
  status?: ComponentProps<typeof WaiverGroup>["status"],
  canOpenClearance = false,
  gap?: ComponentProps<typeof WaiverGroup>["gap"],
) {
  return render(
    <WaiverGroup
      diver={profile}
      shopSlug="blue-mantis"
      personId="person-1"
      locale="en-US"
      t={staffTranslator("en-US")}
      timezone="America/Cancun"
      canOpenClearance={canOpenClearance}
      status={status}
      gap={gap}
    />,
  );
}

afterEach(cleanup);

describe("the waiver group", () => {
  /**
   * The door's one fact is where the release stands **and until when** — the
   * standing alone left the reader with the question they opened the record to
   * answer. A state that has no date is already a whole sentence.
   */
  it("carries the standing and its date in the closed door", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        waiver: aSignedWaiver({
          signedAt: new Date("2026-07-21T15:00:00.000Z"),
          expiresAt: new Date("2027-07-21T15:00:00.000Z"),
          medical: null,
        }),
      }),
    );

    // Nothing to send or record, so the group is a plain row: the fact is
    // the whole of it, and there is no door to open onto a copy of it.
    const row = screen.getByTestId("diver-file-group-waiver");
    expect(row).toHaveTextContent(/Signed · Good until Jul 21, 2027/);
    expect(row.querySelector("details")).toBeNull();
  });

  it("labels a UTC-midnight medical cutoff with the shop-local date", () => {
    const profile = (runsOutBeforeTrip: boolean) =>
      diver({
        waiver: aSignedWaiver({
          signedAt: new Date("2026-07-21T15:00:00.000Z"),
          expiresAt: new Date("2027-07-21T00:00:00.000Z"),
          runsOutBeforeTrip,
          medical: aMedicalWaiverMark({
            at: new Date("2026-07-21T00:00:00.000Z"),
            source: "cleared",
            overriddenReferralAt: null,
            clearance: { recordId: "record-1", documentOnFile: true, fromDiver: false },
          }),
        }),
      });
    renderCard(profile(false));

    expect(screen.getByTestId("diver-file-group-waiver")).toHaveTextContent(
      /Good until Jul 20, 2027 \(shop’s local date\)/,
    );

    cleanup();
    renderCard(profile(true));
    expect(screen.getByTestId("diver-file-group-waiver")).toHaveTextContent(
      /Runs out Jul 20, 2027 \(shop’s local date\), before the trip\. Sign again\./,
    );
  });

  /**
   * UX review 2026-10-10, item 27: the signed row was the one row in the file
   * with no arrow, and no way to the signed document. It is a door to it now.
   */
  it("makes a signed release's row a door to its own record, with the door's arrow", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        waiver: aSignedWaiver({
          recordId: "waiver-9",
          signedAt: new Date("2026-07-21T15:00:00.000Z"),
          expiresAt: new Date("2027-07-21T15:00:00.000Z"),
          medical: null,
        }),
      }),
    );
    const row = screen.getByTestId("diver-file-group-waiver");
    expect(within(row).getByRole("link", { name: "Waiver" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/divers/person-1/waivers/waiver-9",
    );
    expect(row.querySelector("svg")).not.toBeNull();
    expect(row.querySelector("details")).toBeNull();
  });

  it("names a minor's co-signer on the plain row", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        waiver: aSignedWaiver({
          signedAt: new Date("2026-07-21T15:00:00.000Z"),
          expiresAt: new Date("2027-07-21T15:00:00.000Z"),
          medical: aMedicalWaiverMark({
            at: new Date("2026-07-21T15:00:00.000Z"),
            source: "cleared",
            overriddenReferralAt: null,
            clearance: null,
            guardian: { name: "Jordan Guardian", relationship: "parent" },
          }),
        }),
      }),
    );

    // The row has no door, so who signed it with them has to be on it.
    const row = screen.getByTestId("diver-file-group-waiver");
    expect(row).toHaveTextContent(
      /Good until Jul 21, 2027(?: \(shop’s local date\))? · Co-signed by Jordan Guardian \(parent\)/,
    );
    expect(row.querySelector("details")).toBeNull();
  });

  /**
   * **The gap is said here, once** (`splitDiverStatus`). The status ledger
   * used to repeat "Waiver has not been sent" above this row; now the row
   * wears the consequence itself: danger ink, and the departure it blocks.
   * Its own "Not signed" already says what is wrong, so no second sentence.
   */
  it("wears a departure blocker in its own row: danger ink and the departure", () => {
    renderCard(diver({ email: "priya@dive.day" }), undefined, false, {
      kind: "waiver",
      tone: "danger",
      sentence: { blocker: { code: "waiver_not_sent" } },
      action: { labelKey: "divers.status.acts.sendWaiver", target: "send_waiver" },
      tripContext: {
        tripId: "trip-1",
        bookingId: "b1",
        startsAt: new Date("2026-10-09T11:30:00.000Z"),
      },
    });
    const door = screen.getByTestId("diver-file-group-waiver").querySelector("summary");
    expect(screen.getByText("Not signed")).toHaveClass("text-danger");
    expect(door).toHaveTextContent("Can’t board Fri, Oct 9 · 6:30 AM.");
    expect(door).not.toHaveTextContent(staff("shared.readiness.blockers.waiverNotSent"));
  });

  /**
   * **A release changed after signing never reads "Signed"**.
   * The departure's blocker holds the seat while the record's own word said
   * "Signed · Good until …" and offered no way on. The door takes the seal's
   * word, and the routes to a fresh signature are open beneath it.
   */
  it("reads a failed seal as Changed after signing, with the routes to sign again", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        waiver: aSignedWaiver({
          signedAt: new Date("2026-07-21T15:00:00.000Z"),
          expiresAt: new Date("2027-07-21T15:00:00.000Z"),
          medical: null,
        }),
      }),
      undefined,
      false,
      {
        kind: "waiver",
        tone: "danger",
        sentence: { blocker: { code: "waiver_seal_failed" } },
        action: { labelKey: "divers.status.acts.sendWaiver", target: "send_waiver" },
        tripContext: {
          tripId: "trip-1",
          bookingId: "b1",
          startsAt: new Date("2026-10-09T11:30:00.000Z"),
        },
      },
    );
    const row = screen.getByTestId("diver-file-group-waiver");
    expect(screen.getAllByText("Changed after signing").length).toBeGreaterThan(0);
    expect(screen.queryByText("Signed")).toBeNull();
    expect(row).not.toHaveTextContent("Good until");
    expect(
      screen.getByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
    ).toBeVisible();
  });

  // Final dock review N2: no seat ahead, so no departure blocker to read the
  // word from; the person's own seal verdict says it.
  it("reads a failed seal as Changed after signing with no seat ahead", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        waiverSealFailed: true,
        waiver: aSignedWaiver({
          signedAt: new Date("2026-07-21T15:00:00.000Z"),
          expiresAt: new Date("2027-07-21T15:00:00.000Z"),
          medical: null,
        }),
      }),
    );
    expect(screen.getAllByText("Changed after signing").length).toBeGreaterThan(0);
    expect(screen.queryByText("Signed")).toBeNull();
  });

  it("says only Not signed when nothing has been sent", () => {
    renderCard(diver({ email: "priya@dive.day" }));
    const door = screen.getByTestId("diver-file-group-waiver").querySelector("summary");
    expect(door).toHaveTextContent(/Waiver\s*Not signed$/);
  });

  /**
   * **One status line, then the ways to fix it** (2026-10-03: "This is quite confusing!"). The open
   * group used to say "Not signed" under the
   * door's own "Not signed", add "Not sent", and hide the four routes behind a
   * "Send options" button. An unsigned release keeps the diver off the boat,
   * so the group opens on its own, onto the routes and nothing else.
   */
  it("opens an unsigned release straight onto the routes, without repeating the door", () => {
    renderCard(diver({ email: "priya@dive.day" }));
    expect(screen.getByTestId("diver-file-group-waiver")).toHaveAttribute("open");
    expect(screen.getAllByText("Not signed")).toHaveLength(1);
    expect(screen.queryByText("Not sent")).toBeNull();
    expect(screen.queryByText("Send options")).toBeNull();
    expect(
      screen.getByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
    ).toBeVisible();
  });

  it("gives the status ledger's Send the waiver a focusable place to land", () => {
    renderCard(diver({ email: "priya@dive.day" }));
    const anchor = document.getElementById("waiver-send");
    expect(anchor).toHaveAttribute("tabindex", "-1");
    expect(anchor).toContainElement(screen.getByRole("button", { name: "Copy link" }));
  });

  /** A held booking stays blocked while this person can still receive a new clean release. */
  it("opens itself on a held medical review", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        waiver: {
          state: "medical_review",
          at: new Date("2026-09-02T15:00:00.000Z"),
        },
      }),
    );

    expect(screen.getByTestId("diver-file-group-waiver")).toHaveAttribute("open");
    expect(
      screen.getByTestId("diver-file-group-waiver").querySelector("summary"),
    ).toHaveTextContent(/Medical review · Held since Sep 2, 2026/);
    expect(screen.getByRole("button", { name: /Record the physician’s answer/ })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
    ).toBeNull();
  });

  /**
   * **The signed form the diver sent, where the answer is recorded**: a link to its own staff
   * route, never the stored address, for any
   * reader who sees the recording control.
   */
  it("offers the doctor's form a held diver sent, by its route", () => {
    const profile = diver({
      waiver: {
        state: "medical_review",
        at: new Date("2026-09-02T15:00:00.000Z"),
      },
    });
    renderCard({
      ...profile,
      diverMedicalForm: { recordId: "rec-9", sentAt: new Date("2026-09-03T15:00:00.000Z") },
    });
    const link = screen.getByRole("link", {
      // The date is one unit, joined by U+00A0 (`keepUnitsWhole`).
      name: /^Open the signed form the diver sent on Sep\s3,\s2026$/,
    });
    expect(link).toHaveAttribute("href", "/api/medical-clearances/rec-9/diver-form");
    // And a way to turn it away, so a wrong photo is not stuck in the slot.
    expect(
      screen.getByRole("button", { name: staff("divers.waiver.rejectDiverForm") }),
    ).toBeTruthy();
  });

  it("offers no doctor's form when the diver sent none", () => {
    renderCard(
      diver({
        waiver: {
          state: "medical_review",
          at: new Date("2026-09-02T15:00:00.000Z"),
        },
      }),
    );
    expect(screen.queryByRole("link", { name: /signed form the diver sent/ })).toBeNull();
  });

  /**
   * **Every row in the group keeps the state row's inset** (pixel-craft
   * class 5). The physician's form, the send options and the outcome line
   * padded themselves `py-3` where the state row above them pads `py-4`, so
   * the grey form sat 12px under its hairline and 12px over the card's edge
   * against 24px from its side. One spelling, `FILE_ROW_INSET`, for all.
   */
  it("insets every row it pads by hand the way the state row is inset", () => {
    const inset = (element: Element | null | undefined) =>
      [...(element?.classList ?? [])].filter((token) => /^(?:[\w-]+:)*p[xytb]-/.test(token));
    const rowOf = (element: Element) => {
      let row: Element | null = element;
      while (row?.parentElement && !row.parentElement.classList.contains("divide-y")) {
        row = row.parentElement;
      }
      return row;
    };

    // The physician's answer: a held review, the one state that offers it.
    const held = renderCard(
      diver({
        email: "priya@dive.day",
        waiver: {
          state: "medical_review",
          at: new Date("2026-09-02T15:00:00.000Z"),
        },
      }),
    );
    const heldState = held.container.querySelector(".divide-y > :first-child");
    expect(inset(heldState)).toEqual(["px-5", "py-4", "sm:px-6"]);
    const clearance = rowOf(screen.getByRole("button", { name: /Record the physician’s answer/ }));
    expect(clearance).not.toBe(heldState);
    expect(inset(clearance)).toEqual(inset(heldState));
    cleanup();

    // The routes and a refusal's outcome line: an unsigned release, which
    // opens straight onto the routes with no state row above them.
    const unsigned = renderCard(diver({ email: "priya@dive.day" }), {
      form: "waiver",
      tone: "warning",
      text: "Confirm you reviewed the medical questionnaire before recording a paper waiver.",
    });
    const options = rowOf(screen.getByRole("button", { name: "Copy link" }));
    const outcome = rowOf(
      instance(
        screen.getAllByText(/Confirm you reviewed the medical questionnaire/).at(-1),
        Element,
      ),
    );
    expect(unsigned.container.querySelector(".divide-y > :first-child")).toBe(options);
    expect(outcome).not.toBe(options);
    expect(inset(options)).toEqual(inset(heldState));
    expect(inset(outcome)).toEqual(inset(heldState));
  });

  /**
   * **A referral the current signature replaced instead of answering**. The standing is "Signed ·
   * Good until …" and the record is, on its
   * face, a clean one — so a closed muted door is the one way a staffer never
   * learns a physician was asked and never answered. The door says it, in
   * warning ink, and opens on it the way a held review does.
   */
  it("carries an unanswered referral on the closed door, and opens on it", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        waiver: aSignedWaiver({
          signedAt: new Date("2026-07-21T15:00:00.000Z"),
          expiresAt: new Date("2027-07-21T15:00:00.000Z"),
          medical: aMedicalWaiverMark({
            at: new Date("2026-07-21T15:00:00.000Z"),
            source: "cleared",
            overriddenReferralAt: new Date("2026-06-02T15:00:00.000Z"),
            clearance: null,
          }),
        }),
      }),
    );

    const group = screen.getByTestId("diver-file-group-waiver");
    const door = group.querySelector("summary");
    expect(door).toHaveTextContent(
      /Signed · Good until Jul 21, 2027(?: \(shop’s local date\))? · Physician referral open since Jun 2, 2026/,
    );
    // Warning ink, because the summary stands on the diver's own second answer
    // rather than on anything the shop has seen.
    expect(door?.querySelector("span")?.className).toContain("text-warning-strong");
    expect(group).toHaveAttribute("open");
  });

  /**
   * **The override stands, and the warning links back** (amending
   * H-20261007-after-physician-says-no): a clean release that replaced an unresolved
   * referral clears the diver, and the record's warning opens the referral.
   */
  it("links the unanswered referral's warning to the referral itself", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        waiver: aSignedWaiver({
          signedAt: new Date("2026-07-21T15:00:00.000Z"),
          expiresAt: new Date("2027-07-21T15:00:00.000Z"),
          medical: aMedicalWaiverMark({
            at: new Date("2026-07-21T15:00:00.000Z"),
            source: "digital",
            overriddenReferralAt: new Date("2026-06-02T15:00:00.000Z"),
            overriddenReferral: {
              recordId: "w-referred",
              personId: "p-1",
              at: new Date("2026-06-02T15:00:00.000Z"),
            },
            overriddenRefusal: null,
            clearance: null,
          }),
        }),
      }),
    );

    const group = screen.getByTestId("diver-file-group-waiver");
    expect(
      within(group).getByText(
        /Referred to a physician on Jun 2, 2026; re-signed with no physician clearance on file/,
      ),
    ).toBeInTheDocument();
    expect(within(group).getByRole("link", { name: "View the referral" })).toHaveAttribute(
      "href",
      expect.stringMatching(/\/divers\/[^/]+\/waivers\/w-referred$/),
    );
  });

  /**
   * **A physician refused an earlier release, and a clean new one cleared the
   * diver anyway**. Allowed; the door says so
   * in warning ink, and the refused record is one tap away.
   */
  it("carries an earlier physician refusal on the door, with a link to it", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        waiver: aSignedWaiver({
          signedAt: new Date("2026-07-21T15:00:00.000Z"),
          expiresAt: new Date("2027-07-21T15:00:00.000Z"),
          medical: aMedicalWaiverMark({
            at: new Date("2026-07-21T15:00:00.000Z"),
            source: "digital",
            overriddenReferralAt: null,
            overriddenRefusal: {
              recordId: "w-refused",
              personId: "person-1",
              at: new Date("2026-06-02T15:00:00.000Z"),
            },
            clearance: null,
          }),
        }),
      }),
    );

    const group = screen.getByTestId("diver-file-group-waiver");
    const door = group.querySelector("summary");
    expect(door).toHaveTextContent(
      /Signed · Good until Jul 21, 2027(?: \(shop’s local date\))? · A physician did not clear them on Jun 2, 2026/,
    );
    expect(door?.querySelector("span")?.className).toContain("text-warning-strong");
    expect(group).toHaveAttribute("open");
    expect(
      within(group).getByRole("link", { name: "View the physician’s decision" }),
    ).toHaveAttribute("href", expect.stringMatching(/\/divers\/[^/]+\/waivers\/w-refused$/));
  });

  it("keeps a physician's refusal behind a door, drawn as a refusal", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        waiver: {
          state: "medical_not_cleared",
          at: new Date("2026-07-14T15:00:00.000Z"),
          declinedAt: new Date("2026-07-21T15:00:00.000Z"),
          evaluatedOn: "2026-07-20",
          evaluation: { recordId: "w-refused", documentOnFile: false, fromDiver: false },
        },
      }),
    );

    const group = screen.getByTestId("diver-file-group-waiver");
    // A disclosure, not the plain row a clean release gets: the state row
    // inside carries the danger ink the closed summary cannot.
    expect(group.tagName).toBe("DETAILS");
    expect(group.querySelector(".text-danger")).not.toBeNull();
    // Danger and open on its own, with no departure to name: a physician's
    // "no" keeps the diver off every boat, whatever the caller passed.
    expect(group.querySelector("summary span.text-sm")?.className).toContain("text-danger");
    expect(group).toHaveAttribute("open");
  });

  it("leaves a clean current release muted and shut", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        waiver: aSignedWaiver({
          signedAt: new Date("2026-07-21T15:00:00.000Z"),
          expiresAt: new Date("2027-07-21T15:00:00.000Z"),
          medical: aMedicalWaiverMark({
            at: new Date("2026-07-21T15:00:00.000Z"),
            source: "cleared",
            overriddenReferralAt: null,
            clearance: null,
          }),
        }),
      }),
    );

    const group = screen.getByTestId("diver-file-group-waiver");
    expect(group).not.toHaveTextContent(/referral open/);
    expect(group.querySelector("span.text-sm")?.className).toContain("text-muted");
    expect(group.querySelector("details")).toBeNull();
  });

  it("offers every route a staffer could take, and only the ones the record supports", () => {
    renderCard(diver({ email: "priya@dive.day", phone: "+13055550142" }));

    expect(
      screen.getByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: staff("divers.stats.sendWaiverViaSms") }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
    ).toBeTruthy();
  });

  it("drops the email button for a diver with no address on file", () => {
    renderCard(diver({ phone: "+13055550142" }));

    expect(
      screen.queryByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: staff("divers.stats.sendWaiverViaSms") }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
  });

  /**
   * A local number is not a textable one: `smsRecipient` refuses anything
   * without an unambiguous country code, so a button offering to text it could
   * only ever come back "no number we can text". The card asks the same question
   * the send does rather than settling for "the field is non-empty".
   */
  it("drops the text button for a number that cannot be dialed internationally", () => {
    renderCard(diver({ email: "priya@dive.day", phone: "555-0142" }));

    expect(
      screen.queryByRole("button", { name: staff("divers.stats.sendWaiverViaSms") }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
    ).toBeTruthy();
  });

  it("keeps the link and the paper attestation for a diver with no contact details at all", () => {
    renderCard(diver({}));

    expect(
      screen.queryByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: staff("divers.stats.sendWaiverViaSms") }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
    ).toBeTruthy();
  });

  /**
   * A current signature has nothing to send — `issueWaiverRequest` refuses it as
   * `already_completed` — so offering four buttons that each answer "they
   * already signed" would be four dead controls on a card whose whole job is to
   * say the diver is covered.
   */
  it("offers nothing to a diver whose release is current", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        phone: "+13055550142",
        waiver: aSignedWaiver({
          expiresAt: new Date("2027-01-01T00:00:00Z"),
          medical: null,
        }),
      }),
    );

    expect(screen.getByTestId("diver-file-group-waiver")).toHaveTextContent(/Signed/);
    expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
    ).toBeNull();
  });

  /**
   * **The door to the physician's evaluation**, and the two
   * reasons it is not drawn.
   *
   * The link is offered only when there is a file *and* this reader may open
   * it. A link that 404s for a divemaster teaches them the diver's record is
   * broken rather than that the document is not theirs to read — and the route
   * behind it answers 404 for exactly that caller, deliberately, so the two
   * would agree on the status and disagree on what it meant.
   */
  function clearedDiver(documentOnFile: boolean, fromDiver = false) {
    return diver({
      waiver: aSignedWaiver({
        expiresAt: new Date("2027-01-01T00:00:00Z"),
        medical: aMedicalWaiverMark({
          at: new Date("2026-05-01T00:00:00Z"),
          source: "cleared",
          overriddenReferralAt: null,
          clearance: { recordId: "record-1", documentOnFile, fromDiver },
        }),
      }),
    });
  }

  it("says when the evaluation is the form the diver sent", () => {
    renderCard(clearedDiver(true, true), undefined, true);
    expect(screen.getByText(/Sent by the diver/)).toBeTruthy();
    cleanup();
    renderCard(clearedDiver(true, false), undefined, true);
    expect(screen.queryByText(/Sent by the diver/)).toBeNull();
  });

  it("offers the evaluation to a reader who may open it", () => {
    renderCard(clearedDiver(true), undefined, true);
    const link = screen.getByRole("link", { name: staff("divers.waiver.openClearanceDocument") });
    expect(link).toHaveAttribute("href", "/api/medical-clearances/record-1");
  });

  it("draws no door for a reader who may not open it", () => {
    renderCard(clearedDiver(true), undefined, false);
    expect(
      screen.queryByRole("link", { name: staff("divers.waiver.openClearanceDocument") }),
    ).toBeNull();
  });

  it("draws no door when the shop kept the paper instead of uploading it", () => {
    // A clearance evidenced by the physician's *name* is a complete record and
    // an ordinary one — there is simply no file, and an offer to open nothing
    // would read as a fault.
    renderCard(clearedDiver(false), undefined, true);
    expect(
      screen.queryByRole("link", { name: staff("divers.waiver.openClearanceDocument") }),
    ).toBeNull();
  });

  /**
   * Each button wears what we last knew about *its own* channel. Before the
   * per-channel record existed there was one delivery status per link, so a
   * text send overwrote everything known about the email — and the row could
   * only ever have lit all three buttons the same way, or none.
   */
  it("marks each channel with its own last outcome, and leaves untried ones bare", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        phone: "+13055550142",
        waiverChannels: { email: "failed", sms: "sent" },
      }),
    );

    expect(screen.getByRole("button", { name: /Email waiver/ }).textContent).toContain(
      "Didn’t go out",
    );
    expect(screen.getByRole("button", { name: /Text waiver/ }).textContent).toContain("Sent");
    // Nothing has been tried on the link, and "untried" is not a state worth a
    // mark on every unsigned waiver in the shop.
    expect(screen.getByRole("button", { name: "Copy link" }).textContent).toBe("Copy link");
  });

  /**
   * The outline is what a staffer sees across a counter, and it is colour. The
   * mark beside the label is the same fact in a *shape*, so the state never
   * rests on hue alone (design principle 6).
   *
   * The outline is the button's own border, 2px in the state's hue (pixel-craft
   * class 6). It was a `ring-2` outside the grey border — two stacked edges —
   * and a ring takes no room, so a failed Email and a sent Text stood 4px apart
   * in a row whose plain buttons keep 8.
   */
  it("never carries a channel's state in color alone", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        phone: "+13055550142",
        waiverChannels: { email: "failed", sms: "sent" },
      }),
    );

    const button = screen.getByRole("button", { name: /Email waiver/ });
    expect(button).toHaveClass("border-2", "border-danger/55");
    expect(button).not.toHaveClass("border-border");
    expect(button.className).not.toMatch(/(^|\s|:)ring-/);
    expect(button.querySelector("svg[aria-hidden='true'] path")).toBeTruthy();
    expect(button.textContent).toContain("Didn’t go out");

    expect(screen.getByRole("button", { name: /Text waiver/ })).toHaveClass(
      "border-2",
      "border-success/50",
    );
    // Untried draws nothing: the plain hairline every secondary wears.
    expect(screen.getByRole("button", { name: "Copy link" })).toHaveClass(
      "border",
      "border-border",
    );
  });

  /**
   * The medical attestation is the control, not a buried confirm — the same
   * guarantee `recordInPersonWaiver` enforces server-side. Opening the paper
   * form must always land on a checkbox naming what the staffer is asserting.
   */
  it("puts the medical attestation in front of the staffer before recording paper", () => {
    renderCard(diver({ email: "priya@dive.day" }));

    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
    );

    const attestation = screen.getByRole("checkbox");
    expect(attestation.getAttribute("required")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") }),
    ).toBeTruthy();
  });

  /**
   * The refusal for a missing attestation is toned `warning`, not `danger` — it
   * is a step the staffer skipped, not something that broke — so "re-open on a
   * danger notice" left the form collapsed over its own error and the staffer
   * had to find the trigger again to tick one box. Any non-success notice on
   * this card is one of the two refusals the action can produce.
   */
  it("comes back with the attestation form still standing after a refusal", () => {
    renderCard(diver({ email: "priya@dive.day" }), {
      form: "waiver",
      tone: "warning",
      text: "Confirm you reviewed the medical questionnaire before recording a paper waiver.",
    });

    expect(screen.getByRole("checkbox")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") }),
    ).toBeTruthy();
  });

  /**
   * The card said "Link sent" about a staffer taking the URL — a delivery
   * DiveDay never made and cannot see. Copying is its own outcome, and the two
   * must not share a sentence.
   */
  // `getAllByText`: the group's closed door carries the same sentence as the
  // row inside it, which is what a door's summary *is* (the group's one useful
  // fact). What must not appear anywhere is the other sentence.
  it("does not call a copied link a sent one", () => {
    renderCard(diver({ email: "priya@dive.day", waiverRequest: "link_copied" }));
    expect(screen.getAllByText(staff("divers.stats.waiverLinkCopied")).length).toBeGreaterThan(0);
    expect(screen.queryByText(staff("divers.stats.waiverSent"))).toBeNull();
  });

  it("calls an expired release expired, and keeps a failed resend on the door", () => {
    renderCard(
      diver({
        email: "priya@dive.day",
        waiver: { state: "lapsed", signedAt: new Date("2025-08-27T14:00:00.000Z") },
        waiverRequest: "failed",
      }),
    );
    const door = screen.getByTestId("diver-file-group-waiver").querySelector("summary");
    expect(door).not.toHaveTextContent("Not signed");
    expect(door).toHaveTextContent(/Last signed Aug 27, 2025/);
    expect(door).toHaveTextContent(staff("divers.stats.waiverFailed"));
  });

  it("still says sent when a message actually went out", () => {
    renderCard(diver({ email: "priya@dive.day", waiverRequest: "not_signed" }));
    expect(screen.getAllByText(staff("divers.stats.waiverSent")).length).toBeGreaterThan(0);
  });

  it("leaves the form closed once the paper release has been recorded", () => {
    renderCard(diver({ email: "priya@dive.day" }), {
      form: "waiver",
      tone: "success",
      text: "Paper waiver recorded, signed and on file.",
    });

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      screen.getByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }),
    ).toBeTruthy();
  });
});

/**
 * **A minor's solo signature is a signed release** (ADR
 * 20260907-guardian-co-signature), so the record says what is actually missing.
 */
describe("a minor's release with no guardian on it", () => {
  const signedAt = new Date("2026-08-27T14:00:00.000Z");

  it("says what is missing rather than 'Not signed'", () => {
    renderCard(diver({ waiver: { state: "guardian_missing", signedAt } }));
    // Once, on the door: the open group carries only the sentence the door
    // does not, and the ways out.
    expect(screen.getAllByText("Guardian signature missing")).toHaveLength(1);
    expect(
      screen.getByText(
        "Signed Aug 27, 2026 by the diver alone; a parent or guardian still has to sign",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Not signed")).toBeNull();
    // The way out is the same as an expired release's: a fresh link.
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
  });

  /**
   * The regression this was written for. A stale pending link makes
   * `waiverRequest` "failed", which deliberately overwrites the standing word —
   * because a failed *send* means the diver has not signed. It must not
   * overwrite this one: the diver signed, and the missing half is somebody
   * else's. The record read "Not signed" over its own line saying they had.
   */
  it("keeps its word when the last waiver message failed to send", () => {
    renderCard(diver({ waiver: { state: "guardian_missing", signedAt }, waiverRequest: "failed" }));
    expect(screen.getAllByText("Guardian signature missing")).toHaveLength(1);
    expect(screen.queryByText("Not signed")).toBeNull();
  });
});
