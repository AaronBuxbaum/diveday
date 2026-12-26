// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { controls } from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import type { RollCallRowState } from "@/lib/boarding/manifests";
import type { OfflineRollCallResult } from "@/lib/boarding/offline-manifest-latest-records";
import { instance } from "@/test/narrow";
import { RollCallException } from "./RollCallException";

afterEach(cleanup);

const t = controls().t;
const none: RollCallRowState = {
  boarded: false,
  recordedNotBoarded: false,
  explicitNotBoarded: false,
  impliedNotBoarded: false,
  notBackAboard: false,
  recordedHere: false,
};
const ashore: RollCallRowState = {
  ...none,
  recordedNotBoarded: true,
  explicitNotBoarded: true,
  recordedHere: true,
};
const missing: RollCallRowState = {
  ...none,
  recordedNotBoarded: true,
  notBackAboard: true,
  recordedHere: true,
};
const aboardHere: RollCallRowState = { ...none, boarded: true, recordedHere: true };

function mark(
  local: boolean,
  state: "boarded" | "not_boarded" = "not_boarded",
): OfflineRollCallResult {
  return {
    state,
    occurredAt: "2026-08-01T15:00:00.000Z",
    pending: local,
    implied: false,
    local,
    clientEventId: local ? "queued-mark" : undefined,
  };
}

function exception({
  rowState = none,
  state,
  isDeparture = true,
  isCrew = false,
  busy = false,
  drafts = {},
}: {
  rowState?: RollCallRowState;
  state?: OfflineRollCallResult;
  isDeparture?: boolean;
  isCrew?: boolean;
  busy?: boolean;
  drafts?: Record<string, string>;
}) {
  const ctx = {
    ...controls(),
    busyBooking: busy ? "b-priya" : "b-other",
    noteDrafts: drafts,
  };
  render(
    <RollCallException
      subject={isCrew ? { crewPersonId: "b-priya" } : { bookingId: "b-priya" }}
      subjectKey="b-priya"
      name="Priya Shah"
      state={state}
      rowState={rowState}
      isDeparture={isDeparture}
      isCrew={isCrew}
      controls={ctx}
    />,
  );
  return ctx;
}

const summary = () => document.querySelector("summary")?.textContent;
const markButton = () =>
  document.querySelector<HTMLButtonElement>("[data-roll-call-exception] > div > button");
const noteBox = () => screen.queryByLabelText(t("manifest.rollCallNoteLabel"));
const sighting = () =>
  screen.queryByRole("button", {
    name: t("shared.offlineManifest.single.confirmAboard", { name: "Priya Shah" }),
  });

describe("what the exception says", () => {
  it.each([
    [
      true,
      false,
      none,
      "shared.offlineManifest.single.exceptionSummaryDeparture",
      "shared.offlineManifest.single.markNotBoarded",
    ],
    [
      true,
      true,
      none,
      "shared.offlineManifest.single.exceptionSummaryDeparture",
      "manifest.crewMarkNotAboard",
    ],
    [
      false,
      false,
      none,
      "shared.offlineManifest.single.exceptionSummaryAfterDive",
      "shared.offlineManifest.single.markNotBackAboard",
    ],
    [
      false,
      true,
      none,
      "shared.offlineManifest.single.exceptionSummaryAfterDive",
      "shared.offlineManifest.single.markNotBackAboard",
    ],
    [
      true,
      false,
      ashore,
      "shared.offlineManifest.single.exceptionSummaryRecorded",
      "shared.presence.notBoarded",
    ],
    [
      true,
      true,
      ashore,
      "shared.offlineManifest.single.exceptionSummaryRecorded",
      "manifest.crewNotAboardCheck",
    ],
    [
      false,
      false,
      missing,
      "shared.offlineManifest.single.exceptionSummaryRecorded",
      "shared.offlineManifest.single.notBackAboardActive",
    ],
    [
      false,
      true,
      missing,
      "shared.offlineManifest.single.exceptionSummaryRecorded",
      "shared.offlineManifest.single.notBackAboardActive",
    ],
  ] as const)(
    "departure=%s crew=%s names the summary and the mark",
    (isDeparture, isCrew, rowState, summaryKey, markKey) => {
      exception({
        isDeparture,
        isCrew,
        rowState,
        state: rowState === none ? undefined : mark(true),
      });
      expect(summary()).toBe(t(summaryKey));
      expect(markButton()?.textContent).toBe(t(markKey));
    },
  );

  it.each([
    [false, "manifest.notBoardedCheckAriaLabel"],
    [true, "manifest.crewNotAboardCheckAriaLabel"],
  ] as const)("names a recorded dock mark's undo for crew=%s", (isCrew, label) => {
    exception({ rowState: ashore, state: mark(true), isCrew });
    expect(markButton()).toHaveAttribute("aria-label", t(label));
  });

  it.each([
    ["nothing recorded at the dock", none, true],
    ["a missing mark after a dive", missing, false],
  ] as const)("gives no undo name for %s", (_, rowState, isDeparture) => {
    exception({ rowState, isDeparture, state: rowState === none ? undefined : mark(true) });
    expect(markButton()).not.toHaveAttribute("aria-label");
  });

  it("says saving on both controls while this row saves, and takes no press", () => {
    exception({ rowState: missing, state: mark(true), isDeparture: false, busy: true });
    const saving = screen.getAllByRole("button", { name: t("words.busy.saving") });
    expect(saving).toHaveLength(2);
    for (const button of saving) expect(button).toBeDisabled();
  });

  it("frees both controls while another row saves", () => {
    exception({ rowState: missing, state: mark(true), isDeparture: false });
    expect(markButton()).toBeEnabled();
    expect(sighting()).toBeEnabled();
  });
});

describe("how a missing mark comes back off", () => {
  it("says a mark made here is undone by tapping it again", () => {
    exception({ rowState: missing, state: mark(true), isDeparture: false });
    expect(screen.getByText(t("manifest.tapToUndoNotBackAboard"))).toBeInTheDocument();
    expect(screen.queryByText(t("shared.offlineManifest.single.markedElsewhere"))).toBeNull();
  });

  it("says a mark made on another device is undone there", () => {
    exception({ rowState: missing, state: mark(false), isDeparture: false });
    expect(
      screen.getByText(t("shared.offlineManifest.single.markedElsewhere")),
    ).toBeInTheDocument();
  });

  it("says nothing of undoing a mark that is not missing", () => {
    exception({ rowState: aboardHere, state: mark(true, "boarded"), isDeparture: false });
    expect(screen.queryByText(t("manifest.tapToUndoNotBackAboard"))).toBeNull();
    expect(screen.queryByText(t("shared.offlineManifest.single.markedElsewhere"))).toBeNull();
    expect(sighting()).toBeNull();
  });

  it("retracts this device's own missing mark on a re-tap", () => {
    const ctx = exception({ rowState: missing, state: mark(true), isDeparture: false });
    fireEvent.click(instance(markButton(), HTMLButtonElement));
    expect(ctx.record).toHaveBeenCalledWith(
      { bookingId: "b-priya" },
      { status: "cleared", retractsClientEventId: "queued-mark" },
      mark(true),
    );
  });

  it("sends a positive sighting, never a retraction, from the sighting control", () => {
    const ctx = exception({ rowState: missing, state: mark(true), isDeparture: false });
    fireEvent.click(instance(sighting(), HTMLButtonElement));
    expect(ctx.record).toHaveBeenCalledWith(
      { bookingId: "b-priya" },
      { status: "boarded" },
      mark(true),
    );
  });
});

describe("the sentence about a missing person", () => {
  it("is offered after a dive while nothing is recorded, and keeps the draft", () => {
    const ctx = exception({ isDeparture: false, drafts: { "b-priya": "Seen at the stern" } });
    expect(noteBox()).toHaveValue("Seen at the stern");
    fireEvent.change(instance(noteBox(), HTMLElement), { target: { value: "Seen at the bow" } });
    const update = vi.mocked(ctx.setNoteDrafts).mock.calls[0][0];
    if (typeof update !== "function") throw new Error("the draft was not merged");
    expect(update({ other: "kept" })).toEqual({ other: "kept", "b-priya": "Seen at the bow" });
  });

  it("is offered when somebody counted aboard turns out not to be", () => {
    const aboard = { ...none, recordedHere: true };
    exception({ rowState: aboard, state: { ...mark(true), state: "boarded" }, isDeparture: false });
    expect(noteBox()).toBeInTheDocument();
    expect(noteBox()?.closest("[data-roll-call-sighting]")).toBeNull();
  });

  it("is not offered at the dock", () => {
    exception({ isDeparture: true });
    expect(noteBox()).toBeNull();
  });

  it("moves to the sighting once the alarm stands", () => {
    exception({ rowState: missing, state: mark(true), isDeparture: false });
    expect(noteBox()).toBeInTheDocument();
    expect(noteBox()?.closest("[data-roll-call-sighting]")).not.toBeNull();
  });

  it("is not offered beside a sighting at the dock", () => {
    exception({
      rowState: { ...ashore, notBackAboard: true },
      state: mark(true),
      isDeparture: true,
    });
    expect(sighting()).toBeInTheDocument();
    expect(noteBox()).toBeNull();
  });
});

it.each([
  [
    "nothing recorded",
    none,
    ["bg-surface", "border-border-strong"],
    ["bg-surface-sunken", "text-danger"],
  ],
  ["not boarded at the dock", ashore, ["bg-surface-sunken"], ["bg-surface", "text-danger"]],
  ["not back aboard", missing, ["bg-danger-tint", "text-danger"], ["border-border-strong"]],
] as const)("inks its button for %s", (_case, rowState, ink, never) => {
  exception({ rowState });
  const worn = markButton()?.className.split(" ") ?? [];
  expect(worn).toEqual(expect.arrayContaining([...ink]));
  expect(worn.filter((token) => never.some((other) => other === token))).toEqual([]);
});
