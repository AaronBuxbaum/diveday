// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { instance } from "@/test/narrow";
import { renderOnDeck } from "@/test/render-on-deck";
import { renderStaff } from "@/test/staff-intl";
import { diverBlockerText } from "./DiverFacts";
import { DiverRowPanel } from "./DiverRowPanel";
import { dangerToned, diver, diverContext, notBackAt, t } from "./diver-roll-call.test-support";
import { diverRowState } from "./diver-row-state";
import type { MissingReportAction } from "./MissingReportButton";

afterEach(cleanup);

it("says a not-back mark came from an earlier day, so its old time is no failed undo", () => {
  const carried = { ...notBackAt(), eventId: "e-1", fromEarlierDay: true };
  const { container, unmount } = renderOnDeck({ divers: [diver({ rollCall: carried })] });
  expect(container).toHaveTextContent("Recorded on an earlier day.");
  unmount();
  renderOnDeck({ divers: [diver({ rollCall: notBackAt() })] });
  expect(document.body).not.toHaveTextContent("Recorded on an earlier day.");
});

describe("the person panel's spacing", () => {
  /**
   * **A list with nothing in it takes no room** (pixel-craft class 4, K-361).
   * The quiet facts under a diver's details — checked in, the age — are a list
   * whose every item is conditional; for a diver with neither it rendered
   * empty, and its `mt-3` stood on the note form's own, 24px where the panel's
   * blocks sit 12 apart (31px from the last fact to the note's label).
   */
  it("hides a list of facts with none to show", () => {
    const sheet = renderOnDeck({ divers: [diver()] }).container;
    const empty = [...sheet.querySelectorAll("ul")].filter((list) => list.childNodes.length === 0);
    expect(empty.length).toBeGreaterThan(0);
    for (const list of empty) expect(list).toHaveClass("empty:hidden");
  });

  /**
   * **The rule under "Resolve blockers on Divers →" sits as far from the link's
   * words as from the next line's** (pixel-craft class 4, K-362). The link is a
   * 44px target round a 24px line, so about 15px of its box is already air under
   * its words; the rule's `my-3` added 12px more above and 12 below — 27px of
   * ink to rule, against 18 from the rule to "Emergency contact". The link's
   * own air is the space above.
   */
  it("spaces the blockers' rule by the ink on each side, not by its box", () => {
    const { container } = renderOnDeck({
      checkpoint: "departure",
      divers: [
        diver({ readiness: { status: "blocked", blockers: [{ code: "certification_missing" }] } }),
      ],
    });
    const rule = container.querySelector("hr");
    expect(rule).toHaveClass("mt-0", "mb-3");
    expect(rule?.className).not.toMatch(/(^|\s)my-/);
  });
});

describe("DiverRowPanel, drawn on its own", () => {
  it("lists a blocked diver's blockers and their one fix at the dock", () => {
    const blocked = diver({
      readiness: { status: "blocked", blockers: [{ code: "certification_missing" }] },
    });
    renderStaff(
      <DiverRowPanel
        context={diverContext({ checkpoint: "departure", isDeparture: true, divers: [blocked] })}
        diver={blocked}
        state={diverRowState(blocked, "departure", true, "America/New_York")}
        bookingNotes={[]}
      />,
    );
    expect(screen.getByRole("link", { name: t("manifest.resolveBlockersLink") })).toHaveAttribute(
      "href",
      `/shop/blue-mantis/trips/00000000-0000-4000-8000-0000000000ff#booking-${blocked.bookingId}`,
    );
  });

  /**
   * **A medical hold the capsule lost still has a home**. After a
   * dive a split team outranks the hold, the dock's blocker list is gone, and the
   * waiver fact is empty for a referred or refused record — so the panel says it.
   */
  it("names a medical hold that a split team took the capsule from", () => {
    const boardedOver = diver({
      boardedEarlier: true,
      readiness: { status: "blocked", blockers: [{ code: "medical_not_cleared" }] },
      buddyAlert: "separated_after_dive",
      buddyTeam: { teamId: "t-1", others: [] },
    });
    const state = diverRowState(boardedOver, "after_dive_1", false, "America/New_York");
    expect(state.capsuleKind).toBe("buddy");
    const { container } = renderStaff(
      <DiverRowPanel
        context={diverContext({ divers: [boardedOver] })}
        diver={boardedOver}
        state={state}
        bookingNotes={[]}
      />,
    );
    expect(container).toHaveTextContent(
      diverBlockerText(t, boardedOver, { code: "medical_not_cleared" }),
    );
    // Warning, never the dock's red: after a dive readiness gates nothing.
    expect(dangerToned(container)).toHaveLength(0);
    expect(screen.queryByRole("link", { name: t("manifest.resolveBlockersLink") })).toBeNull();
  });
});

/**
 * Safety sheet 2026-10-15, item 2: a row marked not back aboard is where the
 * missing diver report starts, for the people who may start one, and nowhere
 * else.
 */
describe("the missing diver report starts from the row that raised it", () => {
  const start = () => screen.queryByRole("button", { name: /Start a missing diver report/ });

  function renderPanel(
    rollCall: ReturnType<typeof notBackAt> | undefined,
    startMissingDiverReport: MissingReportAction | null,
    checkpoint: "departure" | "after_dive_1" = "after_dive_1",
  ) {
    renderOnDeck({
      divers: [diver({ bookingId: "b-9", fullName: "Hugo Brandt", rollCall })],
      checkpoint,
      missingDiver: { startMissingDiverReport },
    });
  }

  it("offers it, named for the diver, on a row marked not back aboard", () => {
    renderPanel(
      notBackAt(),
      vi.fn(async () => null),
    );
    expect(start()).toHaveAccessibleName(`${t("incidents.missingDiver.start")} — Hugo Brandt`);
  });

  it("offers nothing to a reader who may not start a report", () => {
    renderPanel(notBackAt(), null);
    expect(start()).toBeNull();
  });

  it("offers nothing on a row that is not missing, or at the dock", () => {
    renderPanel(
      undefined,
      vi.fn(async () => null),
    );
    expect(start()).toBeNull();
    cleanup();
    // At the dock "not boarded" is "never left": no missing diver.
    renderPanel(
      notBackAt(),
      vi.fn(async () => null),
      "departure",
    );
    expect(start()).toBeNull();
  });
});

/** Issue #4307: dived or sat out, a note beside the count and never part of it. */
describe("the person sheet notes whether a diver went in on the dive just counted", () => {
  const group = () =>
    screen.queryByRole("group", { name: t("manifest.participation.label", { number: 2 }) });
  const panel = (
    seat: ReturnType<typeof diver>,
    overrides: Parameters<typeof diverContext>[0] = {},
    participation: "dived" | "sat_out" | "unknown" = "unknown",
  ) => {
    const action = vi.fn(async () => ({ ok: true }));
    renderStaff(
      <DiverRowPanel
        context={diverContext({
          checkpoint: "after_dive_2",
          divers: [seat],
          diveParticipation: { diveNumber: 2, bySeat: () => participation, action },
          ...overrides,
        })}
        diver={seat}
        state={diverRowState(seat, "after_dive_2", false, "America/New_York")}
        bookingNotes={[]}
      />,
    );
    return action;
  };
  /** What the last tap posted. */
  const posted = (action: ReturnType<typeof panel>) => {
    const call: unknown[] = action.mock.lastCall ?? [];
    const form = call[0];
    return form instanceof FormData ? Object.fromEntries(form) : null;
  };
  const answer = (label: "manifest.participation.dived" | "manifest.participation.satOut") =>
    within(instance(group(), HTMLElement)).getByRole("button", { name: t(label) });

  it("starts unknown, and one tap says sat out", async () => {
    const seat = diver({ bookingId: "b-1" });
    const action = panel(seat);
    expect(answer("manifest.participation.satOut")).toHaveAttribute("aria-pressed", "false");
    expect(answer("manifest.participation.dived")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(answer("manifest.participation.satOut"));
    expect(posted(action)).toEqual({ bookingId: "b-1", participation: "sat_out" });
  });

  it("takes a pressed answer back to unknown, never to the other answer", () => {
    const seat = diver({ bookingId: "b-1" });
    const action = panel(seat, {}, "sat_out");
    expect(answer("manifest.participation.satOut")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(answer("manifest.participation.satOut"));
    expect(posted(action)).toEqual({ bookingId: "b-1", participation: "unknown" });
  });

  it("is not offered at the dock, to a rider, or on a closed cancelled departure", () => {
    const seat = diver({ bookingId: "b-1" });
    panel(seat, { diveParticipation: undefined, checkpoint: "departure", isDeparture: true });
    expect(group()).toBeNull();
    cleanup();
    panel(diver({ bookingId: "b-2", participantType: "rider" }));
    expect(group()).toBeNull();
    cleanup();
    panel(diver({ bookingId: "b-3", participantType: "snorkeler" }));
    expect(group()).toBeNull();
    cleanup();
    panel(seat, { rollCallClosed: true });
    expect(group()).toBeNull();
    cleanup();
    panel(seat);
    expect(group()).not.toBeNull();
  });
});

describe("a tap on dived or sat out that does not land says so", () => {
  const press = async (action: () => Promise<{ ok: boolean }>) => {
    const seat = diver({ bookingId: "b-1" });
    renderStaff(
      <DiverRowPanel
        context={diverContext({
          checkpoint: "after_dive_2",
          divers: [seat],
          diveParticipation: { diveNumber: 2, bySeat: () => "unknown", action },
        })}
        diver={seat}
        state={diverRowState(seat, "after_dive_2", false, "America/New_York")}
        bookingNotes={[]}
      />,
    );
    const group = screen.getByRole("group", {
      name: t("manifest.participation.label", { number: 2 }),
    });
    fireEvent.click(
      within(group).getByRole("button", { name: t("manifest.participation.satOut") }),
    );
    return screen.findByRole("alert");
  };

  it("with no signal, the action rejects and the crew gets the error toast", async () => {
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(await press(offline)).toHaveTextContent(t("manifest.participation.error"));
  });

  it("when the server refuses, the same toast", async () => {
    expect(await press(vi.fn(async () => ({ ok: false })))).toHaveTextContent(
      t("manifest.participation.error"),
    );
  });
});
