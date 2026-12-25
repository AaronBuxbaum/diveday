// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { offlineTripView } from "@/features/boarding/manifest-deck/trip-view";
import { staffTranslator } from "@/i18n/staff-messages";
import { withSavedEnvelope, withSavedMark } from "@/test/saved-roll-call-evidence";
import { controls, savedCopy } from "./section-fixtures.test-support";
import { OfflineTripScreen } from "./TripScreen";

const staff = staffTranslator("en-US");

afterEach(cleanup);

it.each(["unassigned", "ashore"] as const)(
  "explains the actual %s crew cause when opening attention",
  (cause) => {
    const copy = savedCopy();
    const manifest = copy.snapshot.manifests[0];
    if (cause === "unassigned") manifest.crew = [];
    if (cause === "ashore")
      manifest.crew[0].rollCall = {
        state: "not_boarded",
        occurredAt: copy.snapshot.savedAt,
        recordedByName: "Dana",
      };
    withSavedMark(manifest.crew[0]);
    const view = offlineTripView(withSavedEnvelope(copy), "departure");
    if (!view) throw new Error("expected saved departure");
    const ctx = controls();
    render(
      <OfflineTripScreen
        view={view}
        controls={ctx}
        tripId="trip-1"
        foreignPendingChanges={false}
        noteLossMessage=""
        shellVersionCopy={{ updateBanner: "", refreshButton: "", staleBanner: "" }}
        discardNotice={null}
        reconcile={async () => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Needs attention" }));
    const message = ctx.t(
      cause === "unassigned"
        ? "shared.offlineManifest.single.crewNoneAssigned"
        : "shared.offlineManifest.single.crewNoneAboard",
    );
    expect(screen.getByText(message)).toBeVisible();
    expect(ctx.record).not.toHaveBeenCalled();
  },
);

it.each(["capacity", "prior missing"] as const)(
  "prioritizes %s attention even when the current individual count is complete",
  (cause) => {
    const copy = savedCopy();
    const departure = copy.snapshot.manifests[0];
    for (const row of [...departure.divers, ...departure.crew]) {
      row.rollCall = {
        state: "boarded",
        occurredAt: copy.snapshot.savedAt,
        recordedByName: "Dana",
      };
      withSavedMark(row);
    }
    if (cause === "capacity") departure.trip.certifiedTotalPersons = 2;
    if (cause === "prior missing") {
      departure.trip.plannedDives = 2;
      const previous = structuredClone(departure);
      previous.checkpoint = "after_dive_1";
      previous.divers[0].rollCall = {
        state: "not_boarded",
        occurredAt: copy.snapshot.savedAt,
        recordedByName: "Dana",
      };
      withSavedMark(previous.divers[0]);
      const current = structuredClone(departure);
      current.checkpoint = "after_dive_2";
      copy.snapshot.manifests = [departure, previous, current];
    }
    const view = offlineTripView(
      withSavedEnvelope(copy),
      cause === "capacity" ? "departure" : "after_dive_2",
    );
    if (!view) throw new Error("expected saved count");
    expect(view.rollCallComplete).toBe(true);
    const gap = view.previousGaps.get(view.checkpoint);
    if (cause === "prior missing") expect(gap).toMatchObject({ kind: "unmarked", missing: 1 });
    else expect(view.overTotalPersons).toEqual({ aboard: 3, limit: 2 });
    const ctx = controls();
    render(
      <OfflineTripScreen
        view={view}
        controls={ctx}
        tripId="trip-1"
        foreignPendingChanges={false}
        noteLossMessage=""
        shellVersionCopy={{ updateBanner: "", refreshButton: "", staleBanner: "" }}
        discardNotice={null}
        reconcile={async () => {}}
      />,
    );
    expect(screen.queryByText(ctx.t("manifest.deck.complete"))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.review") }));
    expect(screen.queryByText(ctx.t("manifest.deck.complete"))).toBeNull();
    expect(ctx.record).not.toHaveBeenCalled();
  },
);

it("raises no safety attention for a prior count that was left open but lost nobody", () => {
  const copy = savedCopy();
  const departure = copy.snapshot.manifests[0];
  for (const row of [...departure.divers, ...departure.crew]) {
    row.rollCall = { state: "boarded", occurredAt: copy.snapshot.savedAt, recordedByName: "Dana" };
    withSavedMark(row);
  }
  departure.trip.plannedDives = 2;
  const previous = structuredClone(departure);
  previous.checkpoint = "after_dive_1";
  previous.divers[0].rollCall = undefined;
  previous.divers[0].rollCallContext = undefined;
  const current = structuredClone(departure);
  current.checkpoint = "after_dive_2";
  copy.snapshot.manifests = [departure, previous, current];
  const view = offlineTripView(withSavedEnvelope(copy), "after_dive_2");
  if (!view) throw new Error("expected saved count");
  expect(view.previousGaps.get(view.checkpoint)).toMatchObject({ kind: "unmarked", missing: 0 });
  const ctx = controls();
  render(
    <OfflineTripScreen
      view={view}
      controls={ctx}
      tripId="trip-1"
      foreignPendingChanges={false}
      noteLossMessage=""
      shellVersionCopy={{ updateBanner: "", refreshButton: "", staleBanner: "" }}
      discardNotice={null}
      reconcile={async () => {}}
    />,
  );
  expect(screen.queryByRole("button", { name: staff("manifest.deck.review") })).toBeNull();
  expect(screen.queryByRole("button", { name: "Needs attention" })).toBeNull();
});
