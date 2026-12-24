import { describe, expect, it } from "vitest";
import type { SafetyMonth } from "@/features/safety/safety-report/rules";
import { staffTranslator } from "@/i18n/staff-messages";
import { safetyFigures } from "./safety-figures";

const QUIET: SafetyMonth = {
  rollCallsClosed: 3,
  departuresBack: 3,
  boatsBack: 3,
  boardedAtDock: 8,
  unmarkedAtDock: 0,
  certOverrides: 0,
  crewSailings: 0,
  crewCredentialStates: [],
  checkedSailings: 0,
  unknownCredentialSailings: 0,
  unrecordedSailings: 0,
  lapsedSailings: [],
  openRollCalls: [],
  unrecordedCrew: [],
  noCrewDepartures: [],
  noCrewOnRecord: false,
};
const LEFT_OPEN: SafetyMonth["openRollCalls"] = [
  { tripId: "t-1", title: "Reef", startsAt: new Date("2026-06-01T12:00:00Z"), closure: "open" },
];

function figure(key: string, safety: Partial<SafetyMonth>, isYear = false) {
  const found = safetyFigures({
    t: staffTranslator("en-US"),
    safety: { ...QUIET, ...safety },
    yearMonths: null,
    isYear,
    filed: 1,
    drafts: 0,
    activityHref: "/shop/blue-mantis/settings/activity",
  }).find((candidate) => candidate.key === key);
  if (!found) throw new Error(`no ${key} figure`);
  return found;
}

describe("safetyFigures", () => {
  it.each([false, true])(
    "asks for attention while a count is open or a seat unmarked (year: %s)",
    (isYear) => {
      expect(figure("rollCalls", {}, isYear).detailTone).toBe("quiet");
      expect(figure("rollCalls", { openRollCalls: LEFT_OPEN }, isYear).detailTone).toBe(
        "attention",
      );
      expect(figure("boarded", { unmarkedAtDock: 2 }, isYear).detailTone).toBe("attention");
    },
  );

  it("never reads a record with no crew as a zero", () => {
    expect(figure("noCrew", {}).value).toBe("0");
    expect(figure("noCrew", { noCrewOnRecord: true }).value).toBe("—");
    expect(figure("noCrew", { noCrewOnRecord: true }).detail).toBeTruthy();
  });

  it("links the overrides to the month's activity, and not from a year", () => {
    expect(figure("certOverrides", {}).link?.href).toBe("/shop/blue-mantis/settings/activity");
    expect(figure("certOverrides", {}, true).link).toBeUndefined();
  });
});
