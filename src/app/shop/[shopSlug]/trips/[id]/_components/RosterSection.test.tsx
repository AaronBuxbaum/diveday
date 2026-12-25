// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { buttonClass } from "@/components/ui/button";
import { staffTranslator } from "@/i18n/staff-messages";
import { firstRow } from "@/lib/platform/must-exist";
import { instance } from "@/test/narrow";
import { aBooking } from "@/test/roster";
import { aSeatReadiness } from "@/test/seat-readiness";
import { aTripRequirement } from "@/test/trip-requirement";
import { blocked, entry, fixtures, ready, renderRoster } from "./roster.test-support";

const staff = staffTranslator("en-US");

afterEach(cleanup);

/**
 * The rules slice 5d ships on (ADR 20260827-the-departure-is-two-working-surfaces): the roster is
 * **one grouped ledger** whose group bands own the state word and the count, a cleared seat is a
 * name and a drawn mark with no per-row state word, open work keeps its sentence and its fix in the
 * open, and the filter chips are gone because the groups are the filter.
 */

describe("the decompression reminder on the roster (H-20261017-decompression-departure-reminds-crew)", () => {
  const words = "decompression card";
  const rowsFor = (type: "diver" | "snorkeler" | "rider") => ({
    roster: [entry("b1", "Meera Iyer", { participantType: type })],
    readiness: new Map([["b1", aSeatReadiness()]]),
  });

  it("shows once on a decompression departure with a diver aboard", () => {
    renderRoster({ ...rowsFor("diver"), exceedsNoDecoLimits: true });
    expect(screen.getAllByText(new RegExp(words))).toHaveLength(1);
  });

  it("is silent on a departure not marked as decompression diving", () => {
    renderRoster({ ...rowsFor("diver"), exceedsNoDecoLimits: false });
    expect(screen.queryByText(new RegExp(words))).toBeNull();
  });

  it.each(["snorkeler", "rider"] as const)("is silent when only a %s is booked", (type) => {
    renderRoster({ ...rowsFor(type), exceedsNoDecoLimits: true });
    expect(screen.queryByText(new RegExp(words))).toBeNull();
  });

  it("shows for a guide in the water when every guest is a snorkeler", () => {
    renderRoster({ ...rowsFor("snorkeler"), exceedsNoDecoLimits: true, divingCrew: true });
    expect(screen.getAllByText(new RegExp(words))).toHaveLength(1);
  });

  it("is silent once the last diver is released as a no-show", () => {
    const released = rowsFor("diver");
    firstRow(released.roster, "the diver").booking.status = "no_show";
    renderRoster({ ...released, exceedsNoDecoLimits: true });
    expect(screen.queryByText(new RegExp(words))).toBeNull();
  });

  it("is silent on a finished departure's record", () => {
    renderRoster({
      ...rowsFor("diver"),
      exceedsNoDecoLimits: true,
      record: {
        dock: new Map(),
        afterDive: new Set(),
        rollCallTaken: true,
        unaccounted: new Set(),
        countedAboardBlocked: new Map(),
      },
    });
    expect(screen.queryByText(new RegExp(words))).toBeNull();
  });
});

describe("the guests ledger (slice 5d)", () => {
  /**
   * **The bands are the Trip page's second level**. The departure page draws the roster under its
   * own H1 with no summary heading, and the bands were H3: a screen reader moving by level found
   * nothing at 2 on the page the desk uses most.
   */

  /**
   * **A blocker is said on its own diver, however many share it**. "1 blocker shared with other
   * divers, listed above" named neither the problem nor the fix, and there is no batched action for
   * a blocker that a shared line could stand for.
   */

  it("keeps a diver's re-entry ask in the open, and off the cleared group", () => {
    // The ask is the one line on this row the diver wrote, and a request the crew has not answered
    // is still to clear — the same rule the free-text preference note carried before D12 replaced
    // it (ADR 20260904-reef-all-the-way-down, D18).
    renderRoster({
      roster: [entry("c", "Yara Halabi", { reEntryAsk: "deck_word" })],
      readiness: new Map([["c", aSeatReadiness()]]),
    });

    const note = screen.getByText(staff("shared.reEntry.deck_word"));
    expect(note).toBeVisible();
    expect(note.className).not.toMatch(/text-(danger|warning)/);
    expect(screen.getByRole("button", { name: "Yara Halabi" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.queryByRole("heading", { name: /^Ready ·/ })).toBeNull();
  });

  it("offers no filter chips: the groups are the filter", () => {
    renderRoster(fixtures);

    expect(screen.queryByRole("navigation", { name: /filter/i })).toBeNull();
  });

  /**
   * **A finished departure's Trip page is its record**: "Sailed" and "Didn't sail", never "Still to
   * clear", "Ready" or a Blocked capsule on a boat that is home.
   */
  it("files a finished departure as who sailed and who did not, with nothing to clear", () => {
    renderRoster({
      ...fixtures,
      record: {
        dock: new Map([
          [ready.booking.id, "boarded"],
          [blocked.booking.id, "not_boarded"],
        ]),
        afterDive: new Set(),
        rollCallTaken: true,
        unaccounted: new Set(),
        countedAboardBlocked: new Map(),
      },
    });
    expect(screen.getByRole("heading", { name: "Sailed · 1" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Didn’t sail · 1" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: /Still to clear|Ready/ })).toBeNull();
    expect(screen.queryByText("Blocked")).toBeNull();
    expect(screen.queryByText(staff("shared.readiness.blockers.certificationMissing"))).toBeNull();
  });

  it("says the sailed diver's next dive under their row (fifth-loop ideas, item 4)", () => {
    renderRoster({
      ...fixtures,
      record: {
        dock: new Map([[ready.booking.id, "boarded"]]),
        afterDive: new Set(),
        rollCallTaken: true,
        unaccounted: new Set(),
        countedAboardBlocked: new Map(),
        below: new Map([[ready.booking.id, <p key="next">Booked Sat 11:30 AM</p>]]),
      },
    });
    expect(screen.getByText("Booked Sat 11:30 AM")).toBeVisible();
  });

  it("files a seat nobody counted at the dock under its own band, never as Didn't sail", () => {
    renderRoster({
      ...fixtures,
      record: {
        dock: new Map([[ready.booking.id, "boarded"]]),
        afterDive: new Set(),
        rollCallTaken: true,
        unaccounted: new Set(),
        countedAboardBlocked: new Map(),
      },
    });
    expect(screen.getByRole("heading", { name: "Sailed · 1" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Not counted at the dock · 1" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: /Didn’t sail/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: /No roll call taken/ })).toBeNull();
  });

  it("files a diver counted out and not back under its own band, never as Sailed", () => {
    renderRoster({
      ...fixtures,
      record: {
        dock: new Map([
          [ready.booking.id, "boarded"],
          [blocked.booking.id, "boarded"],
        ]),
        afterDive: new Set([blocked.booking.id]),
        rollCallTaken: true,
        unaccounted: new Set([blocked.booking.id]),
        countedAboardBlocked: new Map(),
      },
    });
    expect(screen.getByRole("heading", { name: "Not back aboard · 1" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Sailed · 1" })).toBeVisible();
  });

  it("says on a sailed row, in words and with no control, that the diver was counted aboard while blocked", () => {
    renderRoster({
      ...fixtures,
      record: {
        dock: new Map([
          [ready.booking.id, "boarded"],
          [blocked.booking.id, "boarded"],
        ]),
        afterDive: new Set([blocked.booking.id]),
        rollCallTaken: true,
        unaccounted: new Set(),
        countedAboardBlocked: new Map([
          [
            blocked.booking.id,
            { checkpoint: "after_dive_1", blockers: [{ code: "certification_missing" }] },
          ],
        ]),
      },
    });
    expect(screen.getByRole("heading", { name: "Sailed · 2" })).toBeVisible();
    expect(screen.getByText("1 counted aboard while blocked")).toBeVisible();
    const line = screen.getByText(/Counted aboard \(After dive 1\) while blocked: /);
    expect(line).toBeVisible();
    // One line on the one seat, and the record asks for nothing: no Blocked capsule, no fixes.
    expect(screen.getAllByText(/while blocked: /)).toHaveLength(1);
    expect(screen.queryByText("Blocked")).toBeNull();
  });

  /**
   * A cleared seat with no notes and no arrival has nothing to put at the end of its name line, and
   * the pixel probe found the trailing slot rendered anyway: an empty `div` that still took the
   * line's 12px gap on every such row of ten trip captures, and on a phone wrapped to a line of its
   * own whose 4px row gap put the name 2px above the row's centre.
   */
});

/**
 * Pixel-craft geometry the audit measured on the roster. jsdom has no layout, so each case pins the
 * class arithmetic that puts the pixels where they belong; the pixel probe re-measures the rendered
 * rows.
 */
describe("the roster's row geometry", () => {
  it("keeps requirement remedies and preparation instructions visible on their guest", () => {
    const rusty = entry("r", "Olga Rust");
    renderRoster({
      roster: [
        blocked,
        { ...rusty, booking: { ...rusty.booking, lastDivedBand: "over_five_years" } },
      ],
      readiness: new Map([
        ["a", aSeatReadiness(["certification_missing"])],
        ["r", aSeatReadiness()],
      ]),
      phase: "ready",
    });

    const blocker = screen.getByText(staff("shared.readiness.blockers.certificationMissing"));
    expect(blocker).toBeVisible();
    expect(blocker.closest("details")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Olga Rust" }));
    const warning = screen.getByText(/^Last dived/);
    expect(warning).toBeVisible();
    expect(warning.closest("details")).toBeNull();
  });

  it("opens the guest in place with one name, every remedy before the facts", () => {
    const { container } = renderRoster({ ...fixtures, selectedBookingId: null, phase: "ready" });
    fireEvent.click(screen.getByRole("button", { name: blocked.person.fullName }));
    expect(screen.getAllByText(blocked.person.fullName)).toHaveLength(1);
    const remedy = screen.getByRole("link", { name: /Review certifications/ });
    const facts = screen.getByText("Emergency contact");
    expect(remedy).toBeVisible();
    expect(facts).toBeVisible();
    // Fixes first, then facts.
    expect(remedy.compareDocumentPosition(facts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('details[id^="guest-reference-"]')).toBeNull();
  });

  it("draws the waiver's send as the app's own sm button, as the diver record does", () => {
    const unsent = entry("n", "Nadia Petrov");
    const unsigned = entry("x", "Xavier Lind");
    renderRoster({
      roster: [unsent, unsigned],
      readiness: new Map([
        ["n", aSeatReadiness(["waiver_not_sent", "certification_missing"])],
        ["x", aSeatReadiness(["waiver_pending", "certification_missing"])],
      ]),
    });

    const send = screen.getByRole("button", { name: "Send waiver" });
    expect(send.className).toBe(buttonClass({ variant: "secondary", size: "sm" }));
    expect(send).not.toHaveClass("rounded-full");
  });

  it("gives back the unseen lower half of the certification link's target", () => {
    renderRoster(fixtures);

    const link = screen.getByRole("link", { name: /Review certifications/ });
    expect(link).toHaveClass("min-h-11", "-mb-3", "align-bottom");
  });
});

/** **On the departure page the roster is spaced by the page**. */
describe("the roster's place on the departure page", () => {
  it("carries no top margin of its own", () => {
    const { container } = renderRoster({
      roster: [],
      readiness: new Map(),
    });
    const roster = container.querySelector("#roster");
    expect(roster).not.toBeNull();
    expect(roster?.className).not.toMatch(/(^|\s)mt-/);
  });
});

/** **Every seat is one line, and the line says why**. */
describe("the one-line row", () => {
  it("says each blocker under the name, outside the fold", () => {
    renderRoster({
      roster: [entry("g", "Gus Lin", { dateOfBirth: "2013-01-01" })],
      readiness: new Map([
        ["g", aSeatReadiness(["guardian_signature_missing", "certification_missing"])],
      ]),
    });

    const cert = screen.getByText(staff("shared.readiness.blockers.certificationMissing"));
    expect(cert).toBeVisible();
    expect(cert.closest("details")).toBeNull();
    const guardian = screen.getByText(/Signed by a minor alone/);
    expect(guardian).toBeVisible();
    expect(guardian.closest("details")).toBeNull();
    expect(screen.getByRole("region", { name: "Waiver" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Certification" })).toBeVisible();
  });

  it("names the unsent waiver and the unpaid seat when no blocker does", () => {
    renderRoster({
      roster: [entry("w", "Wen Ito", { participantType: "rider" })],
      readiness: new Map([
        [
          "w",
          aSeatReadiness([], {
            booking: aBooking({ participantType: "rider" }),
            requirement: aTripRequirement({ requiresWaiver: false, requiresPayment: true }),
            statedFree: true,
            waiver: null,
            paymentStatus: "unpaid",
          }),
        ],
      ]),
      requiresPayment: true,
    });

    expect(screen.getByRole("button", { name: "Wen Ito" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByText(staff("trips.roster.reasonWaiverNotSigned"))).toBeVisible();
    expect(screen.getByText(staff("trips.roster.reasonUnpaid"))).toBeVisible();
  });

  it("states no waiver reason for a held seat: that waiver is the matched diver's", () => {
    const held = entry("w", "Wen Ito");
    held.booking.identityUnconfirmedAt = new Date("2026-10-01T12:00:00Z");
    renderRoster({
      roster: [held],
      readiness: new Map(),
    });
    expect(screen.queryByText(staff("trips.roster.reasonWaiverNotSigned"))).toBeNull();
  });
});

/**
 * **A snorkeler held on a medical is told how to board them riding only**
 * (H-20261009-rider-snorkeler-medical).
 */
describe("a snorkeler held on a medical", () => {
  const hint = /change this seat to Rider/i;

  it.each(["medical_review", "medical_not_cleared"] as const)(
    "points a snorkeler's %s hold at the switch to rider",
    (code) => {
      const snorkeler = entry("s", "Sky Lund", { participantType: "snorkeler" });
      renderRoster({
        roster: [snorkeler],
        readiness: new Map([["s", aSeatReadiness([code])]]),
      });
      expect(screen.getAllByText(hint)).toHaveLength(1);
    },
  );

  it("says nothing of the kind to a diver on the same hold", () => {
    renderRoster({
      roster: [entry("d", "Dee Park", { participantType: "diver" })],
      readiness: new Map([["d", aSeatReadiness(["medical_review"])]]),
    });
    expect(screen.queryByText(hint)).toBeNull();
  });

  it("says nothing on a snorkeler blocked for something else", () => {
    renderRoster({
      roster: [entry("s", "Sky Lund", { participantType: "snorkeler" })],
      readiness: new Map([["s", aSeatReadiness(["waiver_not_sent"])]]),
    });
    expect(screen.queryByText(hint)).toBeNull();
  });
});

it("keeps readiness neutral for a booked diver already boarded without counter check-in", () => {
  renderRoster({
    ...fixtures,
    roster: [ready],
    arrival: { controls: new Map(), below: new Map(), boarded: new Set([ready.booking.id]) },
  });
  expect(screen.getByRole("button", { name: ready.person.fullName })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect(screen.queryByRole("heading", { name: /To arrive/ })).toBeNull();
});

describe("the guest folio workflow", () => {
  it("shows a private image directly and honors suppression on the guest folio", () => {
    const confirmed = entry("photo", "Priya Sharma");
    confirmed.person = {
      ...confirmed.person,
      diverPhotoPath: "https://media.invalid/private-person-photos/abcdefghijklmnopqrstuv.jpg",
      staffPhotoPath: "/priya.webp",
    };
    const hidden = entry("hidden", "June Park");
    hidden.person = { ...hidden.person, diverPhotoSuppressed: true, staffPhotoPath: "/june.webp" };
    const { container } = renderRoster({
      ...fixtures,
      roster: [confirmed, hidden],
      selectedBookingId: null,
      phase: "ready",
    });
    expect(container.querySelector('img[src^="/api/person-photos/"]')).not.toBeNull();
    expect(container.querySelector('img[src*="june.webp"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "June Park" }));
    expect(container.querySelector('img[src*="june.webp"]')).toBeNull();
    expect(screen.getByText("JP")).toBeVisible();
  });

  it("shows confirmed guests' photos while held seats keep initials in the list and folio", () => {
    const confirmed = entry("photo", "Priya Sharma");
    confirmed.person = { ...confirmed.person, staffPhotoPath: "/priya.webp" };
    const held = entry("held-photo", "June Park");
    held.person = { ...held.person, staffPhotoPath: "/june.webp" };
    held.booking = { ...held.booking, identityUnconfirmedAt: new Date() };
    const { container } = renderRoster({
      ...fixtures,
      roster: [confirmed, held],
      // Readiness holds a held seat (`calculateReadiness`), so it is a fix.
      readiness: new Map([
        ...fixtures.readiness,
        [held.booking.id, aSeatReadiness(["identity_unconfirmed"])],
      ]),
      selectedBookingId: null,
      phase: "ready",
    });
    expect(container.querySelector('img[src*="priya.webp"]')).not.toBeNull();
    expect(container.querySelector('img[src*="june.webp"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "June Park" }));
    expect(container.querySelector('img[src*="june.webp"]')).toBeNull();
    expect(screen.getByText("JP")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Priya Sharma" }));
    expect(container.querySelector('img[src*="priya.webp"]')).not.toBeNull();
  });

  it("starts with named guest choices and opens each blocker beside its remedy", () => {
    const { container } = renderRoster({ ...fixtures, selectedBookingId: null, phase: "ready" });
    expect(screen.getByRole("region", { name: "Guests" })).toBeVisible();
    expect(screen.getByRole("button", { name: blocked.person.fullName })).toBeVisible();
    expect(container.querySelector("[data-opened-guest]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: blocked.person.fullName }));
    const folio = instance(container.querySelector("li#booking-a"), HTMLElement);
    expect(
      within(folio).getByText(staff("shared.readiness.blockers.certificationMissing")),
    ).toBeVisible();
    expect(within(folio).getByRole("link", { name: /Review certifications/ })).toHaveAttribute(
      "href",
      `/shop/blue-mantis/divers/${blocked.person.id}#cards`,
    );
    const gear = instance(
      within(folio).getByText("Gear").closest("[data-guest-fact]"),
      HTMLElement,
    );
    expect(within(gear).getByRole("link", { name: "Edit" })).toHaveAttribute(
      "href",
      `/shop/blue-mantis/divers/${blocked.person.id}#gear`,
    );
    expect(within(folio).getByRole("button", { name: "Close" })).toBeVisible();
  });
});

/**
 * **Paper passes the day before**: in Getting ready, a guest readiness clears carries the door to
 * their pass when opened; a blocked guest never does, and Filling has none.
 */
describe("paper passes in Getting ready", () => {
  const open = (name: string) => {
    const toggle = screen.queryByRole("button", { name: staff("trips.fixList.allGuests") });
    if (toggle) fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name }));
  };

  it("offers a cleared guest's pass, and not a blocked guest's", () => {
    const { container } = renderRoster({ ...fixtures, selectedBookingId: null, phase: "ready" });
    open(ready.person.fullName);
    const folio = instance(container.querySelector(`li#booking-${ready.booking.id}`), HTMLElement);
    expect(
      within(folio).getByRole("link", { name: staff("print.counter.passDoor") }),
    ).toHaveAttribute("href", expect.stringContaining(`?pass=${ready.booking.id}`));
    open(blocked.person.fullName);
    const held = instance(container.querySelector(`li#booking-${blocked.booking.id}`), HTMLElement);
    expect(within(held).queryByRole("link", { name: staff("print.counter.passDoor") })).toBeNull();
  });

  it("has no pass door while the boat is filling", () => {
    renderRoster({ ...fixtures, selectedBookingId: null, phase: "filling" });
    expect(screen.queryByRole("link", { name: staff("print.counter.passDoor") })).toBeNull();
  });
});

/**
 * **A cancelled trip has nothing to make ready** (layer E): its guests are
 * listed as booked, with no "Can't board yet" and no remedy to chase.
 */
describe("a cancelled trip's guests", () => {
  it("lists who was booked with no readiness to fix", () => {
    renderRoster({
      phase: "listed",
      roster: [entry("g", "Gus Lin"), entry("m", "Meera Iyer")],
      readiness: new Map([
        ["g", aSeatReadiness(["certification_missing"])],
        ["m", aSeatReadiness()],
      ]),
      selectedBookingId: null,
    });
    expect(screen.queryByText(staff("trips.fixList.groups.cantBoard"))).toBeNull();
    expect(screen.queryByText(staff("shared.readiness.blockers.certificationMissing"))).toBeNull();
    const booked = instance(screen.getByText("Booked").closest("section"), HTMLElement);
    fireEvent.click(within(booked).getByRole("button", { expanded: false }));
    expect(screen.getByRole("button", { name: "Gus Lin" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Meera Iyer" })).toBeVisible();
  });
});

describe("what the finished record says nobody counted", () => {
  it("names the seats and crew missed after each dive, and how many Home carried", () => {
    renderRoster({
      ...fixtures,
      record: {
        dock: new Map([
          [ready.booking.id, "boarded"],
          [blocked.booking.id, "boarded"],
        ]),
        afterDive: new Set(),
        rollCallTaken: true,
        unaccounted: new Set(),
        countedAboardBlocked: new Map(),
        notCountedAfterDive: new Map([[blocked.booking.id, 2]]),
        crewNotCountedAfterDive: [
          { personId: "c1", name: "Ana Ruiz", dive: 1 },
          { personId: "c2", name: "Ben Ortiz", dive: 1 },
          { personId: "c3", name: "Cy Park", dive: 2 },
        ],
        homeNotCounted: 3,
      },
    });
    const t = staffTranslator("en-US");
    expect(screen.getByText(t("trips.roster.recordHomeNotCounted", { count: 3 }))).toBeVisible();
    expect(
      screen.getByRole("heading", {
        name: `${t("trips.roster.groupNotCountedAfterDive", { dive: 2 })} · 1`,
      }),
    ).toBeVisible();
    for (const [dive, names] of [
      [1, "Ana Ruiz and Ben Ortiz"],
      [2, "Cy Park"],
    ] as const)
      expect(
        screen.getByText(t("manifest.stage.crewNotCountedAfterDive", { dive, names })),
      ).toBeVisible();
  });
});
