// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ROLL_CALL_ROW_TONE } from "@/components/row-tones";
import {
  controls,
  savedCopy,
} from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineRollCallResult } from "@/lib/boarding/offline-manifest-latest-records";
import type {
  OfflineManifestEnvelope,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { mapNonEmpty } from "@/lib/platform/non-empty-list";
import { instance } from "@/test/narrow";
import { DeckCrewRows } from "./CrewRollCall";
import { type OfflineTripView, offlineTripView } from "./trip-view";

const staff = staffTranslator("en-US");

/**
 * **The crew half of the head count, a row at a time**: what each crew row
 * says, which taps it offers, and how loudly the section speaks when a crew
 * member is not back aboard.
 */

afterEach(cleanup);

type Checkpoint = "departure" | "after_dive_1";

function crewTap(
  checkpoint: Checkpoint,
  status: "boarded" | "not_boarded",
  syncStatus: "pending" | "applied" = "pending",
): OfflineRollCallEvent {
  return {
    clientEventId: `${checkpoint}-crew-dana-${status}`,
    snapshotId: "snap-trip-1",
    snapshotSavedAt: "2026-08-01T12:00:00.000Z",
    tripId: "trip-1",
    crewPersonId: "crew-dana",
    checkpoint,
    status,
    occurredAt: "2026-08-01T14:30:00.000Z",
    syncStatus,
  };
}

/** The fixture's one-divemaster copy, with a count after the dive as well as at the dock. */
function crewView(
  checkpoint: Checkpoint = "departure",
  edit: (envelope: OfflineManifestEnvelope) => void = () => {},
): OfflineTripView {
  const envelope = savedCopy();
  const [dock] = envelope.snapshot.manifests;
  envelope.snapshot.manifests = [dock, { ...dock, checkpoint: "after_dive_1" }];
  edit(envelope);
  const view = offlineTripView(envelope, checkpoint);
  if (!view) throw new Error("the fixture carries the checkpoint");
  return view;
}

/** Sets Dana's reading directly, for the row facts that read only her state. */
function withDana(view: OfflineTripView, patch: Partial<OfflineTripView["crewWithKeys"][number]>) {
  view.crewWithKeys = view.crewWithKeys.map((member) => ({ ...member, ...patch }));
  return view;
}

const saved = (patch: Partial<OfflineRollCallResult> = {}): OfflineRollCallResult => ({
  state: "boarded",
  occurredAt: "2026-08-01T12:55:00.000Z",
  pending: false,
  implied: false,
  local: false,
  ...patch,
});

function draw(view: OfflineTripView, ctx = controls()) {
  const { container } = render(<DeckCrewRows view={view} controls={ctx} />);
  const section = instance(container.querySelector("section"), HTMLElement);
  const row = container.querySelector("li");
  return { section, row, ctx };
}

const heading = () => screen.getByText(staff("shared.offlineManifest.single.crewHeading"));

describe("DeckCrewRows: the section's voice", () => {
  it("alarms when a crew member is not back aboard after the dive", () => {
    const { section, row } = draw(
      crewView("after_dive_1", (e) => {
        e.events = [crewTap("after_dive_1", "not_boarded")];
      }),
    );
    expect(section).toHaveTextContent("1 crew member is not back aboard.");
    expect(section).toHaveClass("border-danger", "bg-danger-tint");
    expect(heading()).toHaveClass("text-danger");
    expect(row).toHaveAttribute("data-print-critical", "");
    expect(row).toHaveClass(...ROLL_CALL_ROW_TONE.notBackAboard.split(" "));
    expect(
      within(instance(row, HTMLElement)).getByRole("heading", { level: 3 }).nextElementSibling,
    ).toHaveClass("text-danger");
    // No aboard tap beside the alarm: the mark says it, the panel takes it back.
    expect(screen.queryByRole("button", { name: staff("manifest.crewMarkAboard") })).toBeNull();
  });

  it("settles to green once every crew member is accounted for", () => {
    const { section, row } = draw(
      crewView("departure", (e) => {
        e.events = [crewTap("departure", "boarded")];
      }),
    );
    expect(section).toHaveTextContent("1 crew member, accounted for");
    expect(section).toHaveClass("border-success/40", "bg-success/10");
    expect(heading()).not.toHaveClass("text-danger");
    expect(row).not.toHaveAttribute("data-print-critical");
    expect(row).toHaveClass(...ROLL_CALL_ROW_TONE.boarded.split(" "));
  });

  it("stays quiet and neutral while the crew are still to call", () => {
    const { section, row } = draw(crewView());
    expect(section).toHaveTextContent("1 crew member still to call");
    expect(section).toHaveClass("border-border-strong", "bg-surface");
    expect(heading()).not.toHaveClass("text-danger");
    expect(row).toHaveClass(...ROLL_CALL_ROW_TONE.awaiting.split(" "));
    expect(
      within(instance(row, HTMLElement)).getByRole("heading", { level: 3 }).nextElementSibling,
    ).toHaveClass("text-ink");
  });

  it("says nobody is assigned, with no list, on a trip with no crew", () => {
    const { section, row } = draw(
      crewView("departure", (e) => {
        e.snapshot.manifests = mapNonEmpty(e.snapshot.manifests, (m) => ({ ...m, crew: [] }));
      }),
    );
    expect(section).toHaveTextContent("No crew are assigned to this trip");
    expect(row).toBeNull();
    expect(section.querySelector("ul")).toBeNull();
  });

  it("says nobody aboard is on the crew list when every crew member stayed ashore", () => {
    const { section } = draw(
      crewView("departure", (e) => {
        e.events = [crewTap("departure", "not_boarded")];
      }),
    );
    expect(section).toHaveTextContent("Every crew member on this trip is marked ashore");
  });
});

describe("DeckCrewRows: one crew row", () => {
  it("says a tap made here is waiting to send, and a saved one is not", () => {
    const { row } = draw(
      crewView("departure", (e) => {
        e.events = [crewTap("departure", "boarded")];
      }),
    );
    expect(row).toHaveTextContent("waiting to send");
    cleanup();
    const sent = draw(withDana(crewView(), { state: saved() }));
    expect(sent.row).not.toHaveTextContent("waiting to send");
  });

  it("names another departure the crew member is printed on, at the dock, before anyone taps", () => {
    draw(withDana(crewView(), { clashDepartures: ["Wreck Dive"] }));
    expect(screen.getByText("Also scheduled on Wreck Dive at these hours.")).toBeVisible();
  });

  it.each([
    ["once someone has tapped", crewView(), { clashDepartures: ["Wreck Dive"], state: saved() }],
    ["after a dive", crewView("after_dive_1"), { clashDepartures: ["Wreck Dive"] }],
    ["with no other departure", crewView(), { clashDepartures: [] }],
  ])("says nothing of another departure %s", (_, view, patch) => {
    draw(withDana(view, patch));
    expect(screen.queryByText(/Also scheduled on/)).toBeNull();
  });

  it("shows the sentence already on the record", () => {
    draw(withDana(crewView(), { state: saved({ note: "Swam to the mooring line" }) }));
    expect(screen.getByText("Swam to the mooring line")).toBeVisible();
  });

  it("names the crew member's buddy team, and nothing when there is none", () => {
    draw(withDana(crewView(), { buddyTeamNames: ["Priya Shah"] }));
    expect(screen.getByText("Buddy team: Priya Shah")).toBeVisible();
    cleanup();
    draw(withDana(crewView(), { buddyTeamNames: [] }));
    expect(screen.queryByText(/Buddy team/)).toBeNull();
  });

  it("offers the aboard tap and the exception panel on a current copy", () => {
    const { row } = draw(crewView());
    expect(screen.getByRole("button", { name: staff("manifest.crewMarkAboard") })).toBeEnabled();
    expect(row?.querySelector("details")).not.toBeNull();
  });

  it.each([
    ["an expired copy", (view: OfflineTripView) => Object.assign(view, { expired: true })],
    ["a crew member with no id", (view: OfflineTripView) => withDana(view, { id: "" })],
  ])("offers no tap and no panel on %s", (_, edit) => {
    const { row } = draw(edit(crewView()));
    expect(screen.queryByRole("button", { name: staff("manifest.crewMarkAboard") })).toBeNull();
    expect(row?.querySelector("details")).toBeNull();
  });

  it("names the tap as an undo once the crew member is aboard", () => {
    draw(withDana(crewView(), { state: saved() }));
    expect(
      screen.getByRole("button", { name: staff("manifest.crewAboardCheckAriaLabel") }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: staff("manifest.crewMarkAboard") })).toBeNull();
  });

  it("holds the tap while this crew member saves, or while their marks conflict", () => {
    draw(crewView(), { ...controls(), busyBooking: "crew-dana" });
    expect(screen.getByRole("button", { name: staff("manifest.crewMarkAboard") })).toBeDisabled();
    cleanup();
    draw(withDana(crewView(), { state: saved({ evidenceConflict: true }) }));
    expect(
      screen.getByRole("button", { name: staff("manifest.crewAboardCheckAriaLabel") }),
    ).toBeDisabled();
    cleanup();
    draw(withDana(crewView(), { state: saved({ evidenceConflict: false }) }), {
      ...controls(),
      busyBooking: "b-priya",
    });
    expect(
      screen.getByRole("button", { name: staff("manifest.crewAboardCheckAriaLabel") }),
    ).toBeEnabled();
  });

  it("records an uncalled crew member aboard", () => {
    const { ctx } = draw(crewView());
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.crewMarkAboard") }));
    expect(ctx.record).toHaveBeenCalledExactlyOnceWith(
      { crewPersonId: "crew-dana" },
      { status: "boarded" },
      undefined,
    );
  });

  it("takes back this device's own aboard tap on a second tap", () => {
    const state = saved({ local: true, pending: true, clientEventId: "tap-1" });
    const { ctx } = draw(withDana(crewView(), { state }));
    fireEvent.click(
      screen.getByRole("button", { name: staff("manifest.crewAboardCheckAriaLabel") }),
    );
    expect(ctx.record).toHaveBeenCalledExactlyOnceWith(
      { crewPersonId: "crew-dana" },
      { status: "cleared", retractsClientEventId: "tap-1" },
      state,
    );
  });
});
