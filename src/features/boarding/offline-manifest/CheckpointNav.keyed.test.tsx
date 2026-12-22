// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, expect, it } from "vitest";
import { offlineTripView } from "@/features/boarding/manifest-deck/trip-view";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { OfflineCheckpointNav } from "./CheckpointNav";
import { controls, savedCopy } from "./section-fixtures.test-support";

afterEach(cleanup);

function twoDiveCopy(): OfflineManifestEnvelope {
  const copy = savedCopy();
  const [dock] = copy.snapshot.manifests;
  const at = (checkpoint: "departure" | "after_dive_1" | "after_dive_2") => ({
    ...dock,
    trip: { ...dock.trip, plannedDives: 2 },
    checkpoint,
  });
  return {
    ...copy,
    snapshot: {
      ...copy.snapshot,
      manifests: [at("departure"), at("after_dive_1"), at("after_dive_2")],
    },
    events: [],
  };
}

it("never draws the last checkpoint's question on the checkpoint it opened", () => {
  const envelope = twoDiveCopy();
  const trip = controls();
  const promptInEachCommit: boolean[] = [];
  const recordCommit = () => promptInEachCommit.push(screen.queryByRole("alert") !== null);
  const at = (checkpoint: "after_dive_1" | "after_dive_2") => {
    const view = offlineTripView(envelope, checkpoint);
    if (!view) throw new Error("the fixture carries a manifest");
    return (
      <Profiler id="nav" onRender={recordCommit}>
        <OfflineCheckpointNav view={view} controls={trip} />
      </Profiler>
    );
  };
  const { rerender } = render(at("after_dive_1"));
  fireEvent.click(screen.getByRole("button", { name: /after dive 2/i }));
  expect(screen.getByRole("alert")).toBeInTheDocument();

  promptInEachCommit.length = 0;
  rerender(at("after_dive_2"));

  expect(promptInEachCommit.length).toBeGreaterThan(0);
  expect(promptInEachCommit).not.toContain(true);
});
