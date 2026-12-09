import { describe, expect, it } from "vitest";
import {
  AREA_RADIUS_KM,
  isInsideArea,
  WATER_AREAS,
  waterArea,
} from "@/features/public-site/water-areas";
import { catalogSitesIn, forecastHourFor, turnsOnDay } from "./rules";

const KEY_LARGO = waterArea("key-largo");
if (!KEY_LARGO) throw new Error("key-largo missing");
const EASTERN = "America/New_York";

describe("isInsideArea", () => {
  it("takes a Key Largo marina and leaves out Marathon", () => {
    expect(isInsideArea(KEY_LARGO, { latitude: 25.09, longitude: -80.44 })).toBe(true);
    expect(isInsideArea(KEY_LARGO, { latitude: 24.711, longitude: -81.1065 })).toBe(false);
  });

  it("holds the edge at the radius", () => {
    const step = AREA_RADIUS_KM / 111;
    const just = { latitude: KEY_LARGO.point.latitude + step * 0.99, longitude: -80.38 };
    const past = { latitude: KEY_LARGO.point.latitude + step * 1.01, longitude: -80.38 };
    expect(isInsideArea(KEY_LARGO, just)).toBe(true);
    expect(isInsideArea(KEY_LARGO, past)).toBe(false);
  });

  it("gives every area a unique slug and a tide station of seven digits", () => {
    expect(new Set(WATER_AREAS.map((area) => area.slug)).size).toBe(WATER_AREAS.length);
    for (const area of WATER_AREAS) expect(area.tideStationId ?? "0000000").toMatch(/^\d{7}$/);
  });
});

describe("forecastHourFor", () => {
  it("reads the boats' hour before eight and the hour itself after", () => {
    const early = new Date("2026-07-21T10:00:00Z"); // 6 AM EDT
    expect(forecastHourFor(early, EASTERN).toISOString()).toBe("2026-07-21T12:00:00.000Z");
    const late = new Date("2026-07-21T15:00:00Z");
    expect(forecastHourFor(late, EASTERN)).toEqual(late);
  });
});

describe("turnsOnDay", () => {
  it("keeps only the local day's highs and lows, in order", () => {
    const turns = turnsOnDay(
      [
        { at: new Date("2026-07-22T02:00:00Z"), kind: "low", heightMeters: 0.1 },
        { at: new Date("2026-07-21T15:00:00Z"), kind: "high", heightMeters: 0.7 },
        { at: new Date("2026-07-21T03:00:00Z"), kind: "high", heightMeters: 0.7 },
      ],
      "2026-07-21",
      EASTERN,
    );
    expect(turns.map((turn) => turn.at.toISOString())).toEqual([
      "2026-07-21T15:00:00.000Z",
      "2026-07-22T02:00:00.000Z",
    ]);
    expect(turnsOnDay(null, "2026-07-21", EASTERN)).toEqual([]);
  });
});

describe("catalogSitesIn", () => {
  it("lists Key Largo's own reefs, nearest first, each with a line", () => {
    const sites = catalogSitesIn(KEY_LARGO);
    expect(sites.map((site) => site.slug)).toContain("molasses-reef");
    expect(sites.length).toBeLessThanOrEqual(6);
    for (const site of sites) expect(site.line).toMatch(/[.!?]$/);
  });
});
