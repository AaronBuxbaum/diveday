import { describe, expect, it } from "vitest";
import {
  type GroupDiverAnswers,
  groupDiverGaps,
  groupDiverStatus,
  groupListSummary,
} from "./diver-status";

const READY: GroupDiverAnswers = {
  answeredAt: new Date("2027-01-02T10:00:00Z"),
  cardAgency: "padi",
  cardLevel: "advanced_open_water",
  cardNumber: "1234AB",
  nitrox: false,
  lastDiveMonth: "2026-09-01",
  rents: ["bcd", "wetsuit"],
  bcdSize: "M",
  wetsuitSize: "L",
  emergencyName: "Sam Lee",
  emergencyPhone: "+1 305 555 0100",
};

describe("groupDiverStatus", () => {
  it("is ready when the boat has everything it asks for", () => {
    expect(groupDiverStatus(READY)).toBe("ready");
    expect(groupDiverGaps(READY)).toEqual([]);
  });

  it("is not started before the first save, even with a name the leader typed", () => {
    expect(groupDiverStatus({ ...READY, answeredAt: null })).toBe("not_started");
  });

  it.each([
    ["agency", { cardAgency: null }],
    ["level", { cardLevel: null }],
    ["number", { cardNumber: "  " }],
  ])("needs a card without its %s", (_part, change) => {
    expect(groupDiverStatus({ ...READY, ...change })).toBe("needs_card");
  });

  it("needs a card before it is halfway, whatever else is missing", () => {
    expect(groupDiverStatus({ ...READY, cardNumber: null, nitrox: null })).toBe("needs_card");
  });

  it.each([
    ["nitrox", { nitrox: null }],
    ["last_dive", { lastDiveMonth: null }],
    ["gear", { rents: null }],
    ["sizes", { bcdSize: null }],
    ["sizes", { wetsuitSize: " " }],
    ["emergency", { emergencyPhone: null }],
    ["emergency", { emergencyName: "" }],
  ])("is halfway with a %s gap", (gap, change) => {
    const answers = { ...READY, ...change };
    expect(groupDiverStatus(answers)).toBe("halfway");
    expect(groupDiverGaps(answers)).toEqual([gap]);
  });

  it("asks no sizes of a diver bringing their own gear", () => {
    expect(groupDiverStatus({ ...READY, rents: [], bcdSize: null, wetsuitSize: null })).toBe(
      "ready",
    );
  });

  it("asks no size for kit that comes in one size", () => {
    expect(
      groupDiverStatus({
        ...READY,
        rents: ["mask", "regulator"],
        bcdSize: null,
        wetsuitSize: null,
      }),
    ).toBe("ready");
  });
});

describe("groupListSummary", () => {
  it("counts the boat's figures", () => {
    const summary = groupListSummary(
      [
        READY,
        { ...READY, nitrox: true, rents: [], lastDiveMonth: "2025-12-01" },
        {
          ...READY,
          answeredAt: null,
          cardNumber: null,
          nitrox: null,
          rents: null,
          lastDiveMonth: null,
        },
      ],
      "2027-01-15",
    );
    expect(summary).toEqual({
      total: 3,
      ready: 2,
      cardsOnFile: 2,
      nitrox: 1,
      rentingGear: 1,
      lastDoveOverAYear: 1,
    });
  });

  it("counts a dive in the same month a year before as within the year", () => {
    const summary = groupListSummary([{ ...READY, lastDiveMonth: "2026-01-01" }], "2027-01-15");
    expect(summary.lastDoveOverAYear).toBe(0);
  });
});
