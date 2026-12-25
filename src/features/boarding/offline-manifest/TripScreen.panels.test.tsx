// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfflineTripControls } from "@/features/boarding/manifest-deck/controls";
import { type OfflineTripView, offlineTripView } from "@/features/boarding/manifest-deck/trip-view";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { withSavedEnvelope } from "@/test/saved-roll-call-evidence";
import { controls, savedCopy } from "./section-fixtures.test-support";
import { OfflineTripScreen } from "./TripScreen";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const t = controls().t;
const boarded = (at: string) => ({
  state: "boarded" as const,
  occurredAt: at,
  recordedByName: "Dana",
});

function derived(change: (copy: OfflineManifestEnvelope) => void = () => {}) {
  const copy = savedCopy();
  const manifest = copy.snapshot.manifests[0];
  for (const row of [...manifest.divers, ...manifest.crew])
    row.rollCall = boarded(copy.snapshot.savedAt);
  change(copy);
  const view = offlineTripView(withSavedEnvelope(copy), "departure");
  if (!view) throw new Error("expected saved departure");
  return view;
}

function screenFor(
  view: OfflineTripView,
  {
    ctx = controls(),
    foreignPendingChanges = false,
    noteLossMessage = "",
  }: { ctx?: OfflineTripControls; foreignPendingChanges?: boolean; noteLossMessage?: string } = {},
) {
  render(
    <OfflineTripScreen
      view={view}
      controls={ctx}
      tripId="trip-1"
      foreignPendingChanges={foreignPendingChanges}
      noteLossMessage={noteLossMessage}
      shellVersionCopy={{ updateBanner: "", refreshButton: "", staleBanner: "" }}
      discardNotice={null}
      reconcile={async () => {}}
    />,
  );
  return ctx;
}

const needsAttention = () => screen.queryAllByRole("button", { name: "Needs attention" });
const more = () => fireEvent.click(screen.getByText("More", { selector: "summary" }));

describe("what the Deck lifts into attention", () => {
  it("raises nothing on a quiet, counted boat", () => {
    screenFor(derived());
    expect(needsAttention()).toHaveLength(0);
  });

  it("raises a refused roll call even with everyone counted", () => {
    const view = derived((copy) => {
      copy.events = [
        {
          clientEventId: "refused",
          snapshotId: copy.snapshot.snapshotId,
          snapshotSavedAt: copy.snapshot.savedAt,
          tripId: "trip-1",
          bookingId: "b-elsewhere",
          checkpoint: "departure",
          status: "boarded",
          occurredAt: copy.snapshot.savedAt,
          syncStatus: "rejected",
        },
      ];
    });
    if (view.rejected !== 1) throw new Error("expected one refused event");
    screenFor(view);
    expect(needsAttention()).not.toHaveLength(0);
  });

  it("names a missing crew member, not an unstaffed boat", () => {
    const later = (() => {
      const copy = savedCopy();
      const manifest = copy.snapshot.manifests[0];
      manifest.checkpoint = "after_dive_1";
      for (const row of manifest.divers) row.rollCall = boarded(copy.snapshot.savedAt);
      manifest.crew[0].rollCall = { ...boarded(copy.snapshot.savedAt), state: "not_boarded" };
      const found = offlineTripView(withSavedEnvelope(copy), "after_dive_1");
      if (!found?.crewMissing) throw new Error("expected missing crew");
      return found;
    })();
    screenFor(later);
    fireEvent.click(needsAttention()[0]);
    expect(
      screen.getByText(
        t("shared.offlineManifest.single.crewNotBackAboard", {
          count: later.crewCounts.crewNotBackAboard,
        }),
      ),
    ).toBeVisible();
    expect(screen.queryByText(t("shared.offlineManifest.single.crewNoneAboard"))).toBeNull();
  });

  it("says nothing of the crew when the crew is fine and something else raised attention", () => {
    const view = derived((copy) => {
      copy.snapshot.manifests[0].trip.certifiedTotalPersons = 2;
    });
    screenFor(view);
    fireEvent.click(needsAttention()[0]);
    expect(screen.queryByText(t("shared.offlineManifest.single.crewNoneAboard"))).toBeNull();
    expect(screen.queryByText(t("shared.offlineManifest.single.crewNoneAssigned"))).toBeNull();
  });

  it("repeats the capacity warning inside attention only when it is the cause", () => {
    const over = derived((copy) => {
      copy.snapshot.manifests[0].trip.certifiedTotalPersons = 2;
      copy.snapshot.manifests[0].trip.exceedsNoDecoLimits = true;
    });
    if (!over.overTotalPersons) throw new Error("expected overloaded fixture");
    screenFor(over);
    fireEvent.click(needsAttention()[0]);
    expect(screen.getAllByText(t("manifest.decompressionReminder"))).toHaveLength(2);
    cleanup();
    const unstaffed = derived((copy) => {
      copy.snapshot.manifests[0].crew = [];
      copy.snapshot.manifests[0].trip.exceedsNoDecoLimits = true;
    });
    screenFor(unstaffed);
    fireEvent.click(needsAttention()[0]);
    expect(screen.getAllByText(t("manifest.decompressionReminder"))).toHaveLength(1);
  });

  it("offers a crew member's conflicting marks for resolution", () => {
    const view = derived((copy) => {
      const manifest = copy.snapshot.manifests[0];
      manifest.crew = [
        manifest.crew[0],
        {
          id: "crew-sal",
          fullName: "Sal Moretti",
          roles: ["captain"],
          rollCall: boarded(copy.snapshot.savedAt),
        },
      ];
      manifest.crew[1].rollCallContext = {
        meetingDay: 0,
        observedEvidenceIds: ["server:a", "server:b"],
        conflict: true,
        orderingUnknown: false,
        unknownMeetingDay: false,
        evidence: [
          {
            id: "server:a",
            status: "boarded",
            occurredAt: copy.snapshot.savedAt,
            recordedByName: "Dana",
            note: null,
            meetingDay: 0,
            observedEvidenceIds: [],
          },
          {
            id: "server:b",
            status: "not_boarded",
            occurredAt: copy.snapshot.savedAt,
            recordedByName: "Lee",
            note: null,
            meetingDay: 0,
            observedEvidenceIds: [],
          },
        ],
      };
    });
    screenFor(view);
    // More keeps one resolver at rest; attention draws a second above the people.
    const resolver = () => screen.queryAllByText("Resolve conflicting marks for Sal Moretti");
    expect(resolver()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.review") }));
    expect(resolver()).toHaveLength(2);
  });
});

describe("what sits in More", () => {
  it("offers a meeting-day choice only when the copy holds more than one day", () => {
    const setMeetingDay = vi.fn();
    const view = derived((copy) => {
      copy.snapshot.rollCallMeetingDays = [
        { startsAt: "2026-08-01T12:00:00.000Z", endsAt: "2026-08-01T16:00:00.000Z" },
        { startsAt: "2026-08-02T12:00:00.000Z", endsAt: "2026-08-02T16:00:00.000Z" },
      ];
    });
    screenFor(view, { ctx: { ...controls(), setMeetingDay } });
    more();
    const select = screen.getByLabelText(t("manifest.conflicts.meetingDay"));
    expect(select).toHaveValue("0");
    fireEvent.change(select, { target: { value: "1" } });
    expect(setMeetingDay).toHaveBeenCalledWith(1);
    cleanup();
    screenFor(
      derived((copy) => {
        copy.snapshot.rollCallMeetingDays = [
          { startsAt: "2026-08-01T12:00:00.000Z", endsAt: "2026-08-01T16:00:00.000Z" },
        ];
      }),
    );
    more();
    expect(screen.queryByLabelText(t("manifest.conflicts.meetingDay"))).toBeNull();
    cleanup();
    screenFor(derived());
    more();
    expect(screen.queryByLabelText(t("manifest.conflicts.meetingDay"))).toBeNull();
  });

  it("shows the day the crew chose", () => {
    const view = derived((copy) => {
      copy.snapshot.rollCallMeetingDays = [
        { startsAt: "2026-08-01T12:00:00.000Z", endsAt: "2026-08-01T16:00:00.000Z" },
        { startsAt: "2026-08-02T12:00:00.000Z", endsAt: "2026-08-02T16:00:00.000Z" },
      ];
    });
    screenFor(view, { ctx: { ...controls(), selectedMeetingDay: 1 } });
    more();
    expect(screen.getByLabelText(t("manifest.conflicts.meetingDay"))).toHaveValue("1");
  });

  it("says which notes were taken off, only when some were", () => {
    screenFor(derived(), { noteLossMessage: "Notes were taken off two marks" });
    more();
    expect(screen.getByText("Notes were taken off two marks")).toBeVisible();
    const withNotice = screen.getAllByRole("status").length;
    cleanup();
    screenFor(derived());
    more();
    expect(screen.queryByText("Notes were taken off two marks")).toBeNull();
    expect(screen.getAllByRole("status")).toHaveLength(withNotice - 1);
  });

  it("says another shop's changes still wait, only when they do", () => {
    screenFor(derived(), { foreignPendingChanges: true });
    expect(screen.getByText(t("shared.offlineManifest.reconcile.foreignPending"))).toBeVisible();
    cleanup();
    screenFor(derived());
    expect(screen.queryByText(t("shared.offlineManifest.reconcile.foreignPending"))).toBeNull();
  });
});
