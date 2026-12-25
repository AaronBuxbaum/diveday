// @vitest-environment jsdom

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { OfflineRollCallEvent } from "@/lib/boarding/offline-manifests";
import { ReviewRoster } from "./ReviewRoster";
import { controls, savedCopy } from "./section-fixtures.test-support";

const t = controls().t;

function roster(
  checkpoint: "departure" | "after_dive_1",
  crewPersonId?: string,
  crewState: "boarded" | "not_boarded" = "not_boarded",
) {
  const current = savedCopy().snapshot;
  const manifest = current.manifests[0];
  if (!manifest?.divers[0] || !manifest.divers[1] || !manifest.crew[0])
    throw new Error("fixture lost its roster");
  manifest.divers[0].rollCall = {
    state: "boarded",
    occurredAt: "2026-08-01T13:00:00.000Z",
    recordedByName: "Sal",
  };
  manifest.divers[1].rollCall = {
    state: "not_boarded",
    occurredAt: "2026-08-01T13:00:00.000Z",
    recordedByName: "Sal",
  };
  manifest.crew[0].rollCall = {
    state: crewState,
    occurredAt: "2026-08-01T13:00:00.000Z",
    recordedByName: "Sal",
  };
  const event: OfflineRollCallEvent = {
    clientEventId: "event-1",
    snapshotId: "snap-trip-1",
    snapshotSavedAt: "2026-08-01T12:00:00.000Z",
    tripId: "trip-1",
    checkpoint,
    status: "boarded",
    occurredAt: "2026-08-01T13:00:00.000Z",
    syncStatus: "pending",
    ...(crewPersonId ? { crewPersonId } : { bookingId: "b-priya" }),
  };
  return render(
    <ReviewRoster current={current} manifest={manifest} event={event} controls={controls()} />,
  );
}

function rows(view: ReturnType<typeof roster>) {
  return [...view.container.querySelectorAll("li")].map((row) => row.textContent);
}

describe("ReviewRoster", () => {
  it("reads not boarded at departure", () => {
    expect(rows(roster("departure"))).toEqual([
      `Priya Shah — ${t("shared.presence.boarded")}`,
      `Marcus Reed — ${t("shared.presence.notBoarded")}`,
      `Dana Divemaster — ${t("shared.presence.notBoarded")}`,
    ]);
  });

  it("reads not back aboard after a dive, for divers and crew alike", () => {
    const missing = t("shared.offlineManifest.single.notBackAboardActive");
    expect(missing).not.toBe(t("shared.presence.notBoarded"));
    expect(rows(roster("after_dive_1")).slice(1)).toEqual([
      `Marcus Reed — ${missing}`,
      `Dana Divemaster — ${missing}`,
    ]);
  });

  it("reads a crew member counted aboard as boarded", () => {
    expect(rows(roster("departure", undefined, "boarded")).at(-1)).toBe(
      `Dana Divemaster — ${t("shared.presence.boarded")}`,
    );
  });

  it("links a crew member's review to the live manifest at that checkpoint", () => {
    const links = roster("after_dive_1", "crew-dana").container.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe(
      "/shop/blue-mantis/trips/trip-1/manifest?checkpoint=after_dive_1",
    );
    expect(roster("after_dive_1").container.querySelectorAll("a")).toHaveLength(0);
  });
});
