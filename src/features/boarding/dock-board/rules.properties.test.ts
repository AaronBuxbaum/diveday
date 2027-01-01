/**
 * The Dock Board never puts a whole surname on a lobby wall, and a weather
 * hold is the one word on a boat not yet out, with its names kept so the
 * divers still find their boat. Example tests: rules.test.ts.
 */
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { property } from "@/test/property";
import { boardDepartureStage, boardName, boardNamesShown } from "./rules";

describe("boardName", () => {
  property(
    "a name of two words keeps one letter of the last",
    [fc.stringMatching(/^[A-Z][a-z]{1,8}$/), fc.stringMatching(/^[A-Z][a-z]{2,10}$/)],
    (first, last) => {
      expect(boardName(`${first} ${last}`)).toBe(`${first} ${last[0]}.`);
    },
  );
});

describe("a weather hold", () => {
  const startsAt = new Date(Date.UTC(2026, 11, 4, 8));
  const endsAt = new Date(Date.UTC(2026, 11, 4, 12));
  const MINUTE = 60 * 1000;
  property(
    "wins over scheduled and boarding before the boat is out, and keeps its names",
    [
      // From the start of the departure's day to the end of the hour of grace.
      fc.integer({ min: -8 * 60, max: 59 }),
      fc.option(fc.integer({ min: -8 * 60, max: 0 }), { nil: null }),
    ],
    (nowMinutes, boardingTapMinutes) => {
      const now = new Date(startsAt.getTime() + nowMinutes * MINUTE);
      const tap =
        boardingTapMinutes === null || boardingTapMinutes > nowMinutes
          ? null
          : {
              stage: "boarding" as const,
              recordedAt: new Date(startsAt.getTime() + boardingTapMinutes * MINUTE),
            };
      const stage = boardDepartureStage(
        { startsAt, endsAt, cancelled: false, held: true, tap, timeZone: "UTC" },
        now,
      );
      expect(stage).toBe("held");
      expect(boardNamesShown(stage)).toBe(true);
    },
  );
});
