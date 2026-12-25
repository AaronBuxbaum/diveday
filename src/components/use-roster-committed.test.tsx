// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { manifestRosterIsCommitted, manifestStaleGeneration } from "./manifest-stale-generation";
import { useRosterCommitted } from "./use-roster-committed";

const committed = (renderId: string) =>
  manifestRosterIsCommitted(
    "trip-1",
    manifestStaleGeneration("trip-1"),
    renderId,
    "t",
    "departure",
  );

it("marks the roster on screen, and only until it is replaced or gone", () => {
  const roster = { tripId: "trip-1", renderToken: "t", checkpoint: "departure" };
  const { rerender, unmount } = renderHook(
    (renderId: string) => useRosterCommitted({ ...roster, renderId }),
    { initialProps: "first" },
  );
  expect(committed("first")).toBe(true);
  rerender("second");
  expect(committed("first")).toBe(false);
  expect(committed("second")).toBe(true);
  unmount();
  expect(committed("second")).toBe(false);
});

it("marks nothing for a render that answers no read", () => {
  renderHook(() =>
    useRosterCommitted({
      ...{ tripId: "trip-1", renderId: "third", renderToken: undefined },
      checkpoint: "departure",
    }),
  );
  expect(committed("third")).toBe(false);
});
