import { expect, it } from "vitest";
import { readinessSnapshotOf } from "./roll-call-readiness";

it("keeps what stood in a diver's way only when they were blocked", () => {
  const blockers = [{ code: "waiver_not_sent" as const }];
  expect(readinessSnapshotOf({ status: "blocked", blockers })).toEqual({
    status: "blocked",
    blockers,
  });
  expect(readinessSnapshotOf({ status: "ready", blockers: [] })).toEqual({
    status: "ready",
    blockers: null,
  });
});
