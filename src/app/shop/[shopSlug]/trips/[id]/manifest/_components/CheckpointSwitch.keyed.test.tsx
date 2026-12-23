// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, expect, it } from "vitest";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import { CheckpointSwitch } from "./CheckpointSwitch";
import { t } from "./diver-roll-call.test-support";
import { tripManifest } from "./manifest-page.test-support";

afterEach(cleanup);

const checkpoints: RollCallCheckpoint[] = ["departure", "after_dive_1", "after_dive_2"];
const manifests: TripManifest[] = checkpoints.map((checkpoint) =>
  tripManifest({
    checkpoint,
    summary: {
      ...tripManifest().summary,
      totalDivers: 8,
      awaiting: checkpoint === "after_dive_1" ? 2 : 0,
    },
  }),
);

it("never draws the last checkpoint's question on the checkpoint it opened", () => {
  const promptInEachCommit: boolean[] = [];
  const recordCommit = () => promptInEachCommit.push(screen.queryByRole("alert") !== null);
  const at = (checkpoint: RollCallCheckpoint) => (
    <Profiler id="switch" onRender={recordCommit}>
      <CheckpointSwitch
        manifests={manifests}
        checkpoint={checkpoint}
        shopSlug="blue-mantis"
        tripId="trip-1"
        t={t}
      />
    </Profiler>
  );
  const { rerender } = render(at("after_dive_1"));
  const dive2 = screen.getAllByRole("link")[2];
  if (!dive2) throw new Error("expected the dive 2 link");
  fireEvent.click(dive2);
  expect(screen.getByRole("alert")).toBeInTheDocument();

  promptInEachCommit.length = 0;
  rerender(at("after_dive_2"));

  expect(promptInEachCommit.length).toBeGreaterThan(0);
  expect(promptInEachCommit).not.toContain(true);
});
