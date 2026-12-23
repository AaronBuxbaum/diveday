import { describe, expect, it } from "vitest";
import { pickStaffMessages } from "./pick-staff-messages";
import { STAFF_MESSAGES } from "./staff-messages";

const bundle = STAFF_MESSAGES["en-US"];
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

describe("pickStaffMessages", () => {
  it("carries a file, a section or one message at its own path, and nothing beside it", () => {
    expect(pickStaffMessages(bundle, ["calendar"])).toEqual({ calendar: bundle.calendar });
    expect(pickStaffMessages(bundle, ["schedule.week"])).toEqual({
      schedule: { week: bundle.schedule.week },
    });
    expect(pickStaffMessages(bundle, ["words.busy.adding", "words.dismiss.neverMind"])).toEqual({
      words: {
        busy: { adding: bundle.words.busy.adding },
        dismiss: { neverMind: bundle.words.dismiss.neverMind },
      },
    });
  });

  it.each([
    [["schedule.week", "schedule.week.asked"] as const],
    [["schedule.week.asked", "schedule.week"] as const],
  ])("keeps the wider of two overlapping paths: %j", (paths) => {
    expect(pickStaffMessages(bundle, paths)).toEqual({ schedule: { week: bundle.schedule.week } });
  });

  it("leaves the shared bundle as it found it", () => {
    const before = JSON.stringify(bundle);
    pickStaffMessages(bundle, ["schedule", "schedule.week.asked", "boats.modeBoat"]);
    expect(JSON.stringify(bundle)).toBe(before);
  });

  it("costs a section's bytes, not its file's", () => {
    expect(bytes(pickStaffMessages(bundle, ["shared.tripDiveFields"]))).toBeLessThan(
      bytes({ shared: bundle.shared }) / 20,
    );
  });

  it("refuses a path the bundle does not hold", () => {
    // @ts-expect-error the path is one the bundle does not hold
    const pick = () => pickStaffMessages(bundle, ["schedule.gone"]);
    expect(pick).toThrow('staff bundle has no "schedule.gone"');
  });
});
