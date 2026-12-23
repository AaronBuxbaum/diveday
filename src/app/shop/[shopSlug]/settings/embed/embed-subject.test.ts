import { expect, it } from "vitest";
import { withKind } from "./embed-subject";

it("keeps a departure between kinds that show departures", () => {
  expect(withKind({ kind: "departure", show: "trip-1" }, "button")).toEqual({
    kind: "button",
    show: "trip-1",
  });
});

it("never carries a departure into courses, nor a course out of them", () => {
  expect(withKind({ kind: "departure", show: "trip-1" }, "courses").show).toBe("");
  expect(withKind({ kind: "courses", show: "open-water" }, "departure").show).toBe("");
});
