import { describe, expect, it } from "vitest";
import type { TodayAction } from "./today";
import type { TodayWave } from "./today-reader";
import { pushBoatClashRows, pushRollCallRows } from "./today-roll-call-rows";
import { rowsContext } from "./today-rows-test-fixtures";

describe("a clash between two departures that read alike", () => {
  const HOUR = 60 * 60 * 1000;
  const startsAt = new Date(rowsContext().now.getTime() + 24 * HOUR);
  const leg = { startsAt, endsAt: new Date(startsAt.getTime() + 4 * HOUR) };
  const twin = (id: string, boatId: string | null) => ({
    id,
    title: "Reef",
    ...leg,
    boatId,
  });
  const zephyr = twin("trip-a", "boat-z");
  const aurora = twin("trip-b", "boat-a");
  const boatNames = new Map([
    ["boat-z", "Zephyr"],
    ["boat-a", "Aurora"],
  ]);
  const crewClash = (otherTripId: string) => ({
    personId: "kai",
    fullName: "Kai",
    otherTripId,
    otherTitle: "Reef",
    legs: [leg],
  });
  const boatClash = (otherTripId: string) => ({
    otherTripId,
    otherTitle: "Reef",
    boatName: "Hull",
  });
  const rows = (state: Partial<TodayWave["crewClashState"]>, names = boatNames) => {
    const quiet = rowsContext().wave.crewClashState;
    const context = rowsContext({ boatNames: names, crewClashState: { ...quiet, ...state } });
    const actions: TodayAction[] = [];
    pushRollCallRows(actions, context);
    pushBoatClashRows(actions, context);
    return actions.map((action) => action.id);
  };

  it("puts the crew and the boat clash on the boat whose name reads first", () => {
    const both = { departures: [zephyr, aurora] };
    expect(
      rows({
        ...both,
        clashes: new Map([
          [zephyr.id, [crewClash(aurora.id)]],
          [aurora.id, [crewClash(zephyr.id)]],
        ]),
      }),
    ).toEqual([`crew-clash:${aurora.id}`]);
    expect(
      rows({
        ...both,
        boatClashes: new Map([
          [zephyr.id, [boatClash(aurora.id)]],
          [aurora.id, [boatClash(zephyr.id)]],
        ]),
      }),
    ).toEqual([`boat-clash:${aurora.id}`]);
  });

  it("reads a departure with no boat before any named one", () => {
    const boatless = twin("trip-z", null);
    expect(
      rows({
        departures: [aurora, boatless],
        clashes: new Map([
          [aurora.id, [crewClash(boatless.id)]],
          [boatless.id, [crewClash(aurora.id)]],
        ]),
      }),
    ).toEqual([`crew-clash:${boatless.id}`]);
  });

  it("says each pair once when three departures share one hull", () => {
    const pelican = twin("trip-c", "boat-p");
    const three = [zephyr, pelican, aurora];
    const boatClashes = new Map(
      three.map((trip) => [
        trip.id,
        three.filter((other) => other !== trip).map((other) => boatClash(other.id)),
      ]),
    );
    const names = new Map([...boatNames, ["boat-p", "Pelican"]]);
    expect(rows({ departures: three, boatClashes }, names)).toEqual([
      `boat-clash:${aurora.id}`,
      `boat-clash:${pelican.id}`,
    ]);
  });

  it("says it on the later departure when the earlier one says nothing", () => {
    const both = { departures: [aurora, zephyr] };
    expect(rows({ ...both, clashes: new Map([[zephyr.id, [crewClash(aurora.id)]]]) })).toEqual([
      `crew-clash:${zephyr.id}`,
    ]);
    expect(rows({ ...both, boatClashes: new Map([[zephyr.id, [boatClash(aurora.id)]]]) })).toEqual([
      `boat-clash:${zephyr.id}`,
    ]);
  });
});
