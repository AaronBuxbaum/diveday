// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RollCallCausalContext } from "@/lib/boarding/roll-call-causality";
import { OfflineCausalConflicts } from "./CausalConflicts";
import type { OfflineTripControls } from "./controls";
import { OfflineDeckRollCall } from "./DeckRollCall";
import { controls, savedCopy } from "./section-fixtures.test-support";
import { offlineTripView } from "./trip-view";

afterEach(cleanup);

const conflict: RollCallCausalContext = {
  meetingDay: 0,
  conflict: true,
  orderingUnknown: false,
  unknownMeetingDay: false,
  observedEvidenceIds: ["event:aboard", "event:ashore"],
  evidence: [
    {
      id: "event:aboard",
      status: "boarded",
      recordedByName: "Dana",
      occurredAt: "2026-08-01T12:00:00.000Z",
      meetingDay: 0,
      observedEvidenceIds: [],
      note: null,
    },
    {
      id: "event:ashore",
      status: "not_boarded",
      recordedByName: "Lee",
      occurredAt: "2026-08-01T12:01:00.000Z",
      meetingDay: 0,
      observedEvidenceIds: [],
      note: null,
    },
  ],
};

/** Priya's two saved marks disagree; Marcus's do not. */
function conflictedView(checkpoint: "departure" | "after_dive_1" = "departure") {
  const envelope = savedCopy();
  const manifest = envelope.snapshot.manifests[0];
  manifest.checkpoint = checkpoint;
  manifest.divers[0].rollCallContext = conflict;
  const view = offlineTripView(envelope, checkpoint);
  if (!view) throw new Error("fixture has the checkpoint");
  return view;
}

function panel() {
  return within(
    screen.getByText("Resolve conflicting marks for Priya Shah").closest("details") as HTMLElement,
  );
}

describe("a saved copy's conflicting marks", () => {
  it("asks only about the person whose marks disagree", () => {
    render(<OfflineCausalConflicts view={conflictedView()} controls={controls()} />);
    expect(screen.getByText("Resolve conflicting marks for Priya Shah")).toBeVisible();
    expect(screen.queryByText(/Resolve conflicting marks for Marcus Reed/)).toBeNull();
    expect(screen.queryByText(/Resolve conflicting marks for Dana Divemaster/)).toBeNull();
  });

  it("words a not-aboard mark as did not board at departure", () => {
    render(<OfflineCausalConflicts view={conflictedView()} controls={controls()} />);
    expect(panel().getByText("Did not board")).toBeVisible();
    expect(panel().queryByText("Not back aboard")).toBeNull();
    expect(panel().getByRole("button", { name: "Confirm did not board" })).toBeVisible();
    expect(panel().queryByRole("button", { name: "Confirm not back aboard" })).toBeNull();
  });

  it("words a not-aboard mark as not back aboard after a dive", () => {
    render(<OfflineCausalConflicts view={conflictedView("after_dive_1")} controls={controls()} />);
    expect(panel().getByText("Not back aboard")).toBeVisible();
    expect(panel().queryByText("Did not board")).toBeNull();
    expect(panel().getByRole("button", { name: "Confirm not back aboard" })).toBeVisible();
    expect(panel().queryByRole("button", { name: "Confirm did not board" })).toBeNull();
  });

  it.each([
    ["Confirm aboard", "boarded"],
    ["Confirm did not board", "not_boarded"],
    ["Take these marks back", "cleared"],
  ] as const)("%s records %s against the conflicting evidence", async (name, status) => {
    const ctx = controls();
    render(<OfflineCausalConflicts view={conflictedView()} controls={ctx} />);
    expect(panel().getAllByRole("button")).toHaveLength(3);
    await act(async () => fireEvent.click(panel().getByRole("button", { name })));
    expect(ctx.record).toHaveBeenCalledExactlyOnceWith(
      { bookingId: "b-priya" },
      { status, reconcilesEvidence: true },
    );
  });

  it("locks every answer on an expired copy", () => {
    const view = conflictedView();
    view.expired = true;
    render(<OfflineCausalConflicts view={view} controls={controls()} />);
    for (const button of panel().getAllByRole("button")) expect(button).toBeDisabled();
  });

  it("locks the answers only while this person is saving", () => {
    const busy = { ...controls(), busyBooking: "b-priya" };
    const { unmount } = render(<OfflineCausalConflicts view={conflictedView()} controls={busy} />);
    for (const button of panel().getAllByRole("button")) expect(button).toBeDisabled();
    unmount();
    const other = { ...controls(), busyBooking: "b-marcus" };
    render(<OfflineCausalConflicts view={conflictedView()} controls={other} />);
    for (const button of panel().getAllByRole("button")) expect(button).toBeEnabled();
  });
});

describe("an answer inside the deck", () => {
  function deck(record: OfflineTripControls["record"]) {
    const view = conflictedView();
    const ctx = { ...controls(), record };
    render(
      <OfflineDeckRollCall
        view={view}
        controls={ctx}
        details={null}
        attention={<OfflineCausalConflicts view={view} controls={ctx} />}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Review reports" }));
    return ctx;
  }

  it("holds the deck while the answer saves and frees it after", async () => {
    let settle: (value: false) => void = () => {};
    deck(vi.fn(() => new Promise<false>((resolve) => (settle = resolve))));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm aboard" })));
    expect(screen.getByRole("button", { name: "Find a person" })).toBeDisabled();
    await act(async () => settle(false));
    expect(screen.getByRole("button", { name: "Find a person" })).toBeEnabled();
  });

  it("shows a queued answer as saved here, waiting for signal", async () => {
    deck(
      vi.fn(async () => ({
        ok: true as const,
        observedAt: "2026-08-01T12:05:00.000Z",
        eventId: "queued-priya",
        pending: true,
      })),
    );
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm aboard" })));
    expect(screen.getByRole("heading", { name: "Priya Shah" })).toBeVisible();
    expect(screen.getByText("Saved here · sends with signal")).toBeVisible();
  });

  it("shows a sent answer's own time and no waiting line", async () => {
    deck(
      vi.fn(async () => ({
        ok: true as const,
        observedAt: "2026-08-01T12:05:00.000Z",
        eventId: "saved-priya",
        pending: false,
      })),
    );
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm aboard" })));
    expect(screen.getByRole("heading", { name: "Priya Shah" })).toBeVisible();
    expect(screen.queryByText("Saved here · sends with signal")).toBeNull();
    expect(document.querySelector('time[datetime="2026-08-01T12:05:00.000Z"]')).toBeTruthy();
  });

  it.each([
    ["refused", false as const],
    ["unconfirmed", undefined],
  ])("leaves a %s answer on the report", async (_, outcome) => {
    deck(vi.fn(async () => outcome));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm aboard" })));
    expect(screen.queryByRole("heading", { name: "Priya Shah" })).toBeNull();
    expect(screen.getByText("Resolve conflicting marks for Priya Shah")).toBeVisible();
  });
});
