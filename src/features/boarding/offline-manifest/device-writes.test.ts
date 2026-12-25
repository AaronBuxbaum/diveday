import { describe, expect, it } from "vitest";
import { type DeviceWriteEvent, deviceWritesReducer, NO_DEVICE_WRITES } from "./device-writes";

const applied = (...events: DeviceWriteEvent[]) =>
  events.reduce(deviceWritesReducer, NO_DEVICE_WRITES);

describe("deviceWritesReducer", () => {
  it("marks one kind of row busy and counts the write", () => {
    expect(applied({ type: "started", row: "arrival", id: "b-priya" })).toEqual({
      busy: { booking: null, checklistItem: null, arrival: "b-priya" },
      active: 1,
    });
  });

  it("frees the row and counts the write out", () => {
    expect(
      applied(
        { type: "started", row: "booking", id: "b-priya" },
        { type: "finished", row: "booking", id: "b-priya" },
      ),
    ).toEqual(NO_DEVICE_WRITES);
  });

  it("leaves a row tapped later busy when the earlier write lands", () => {
    expect(
      applied(
        { type: "started", row: "booking", id: "b-priya" },
        { type: "started", row: "booking", id: "b-ben" },
        { type: "finished", row: "booking", id: "b-priya" },
      ),
    ).toEqual({ busy: { booking: "b-ben", checklistItem: null, arrival: null }, active: 1 });
  });
});
