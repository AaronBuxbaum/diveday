import { describe, expect, it, vi } from "vitest";
import { DEFAULT_DOCK_DAY_RHYTHM } from "@/lib/sites/diver-planning";
import { oneWindowPerSite, tideWindowsForDeparture } from "./departure-tides";

const NOAA_PAYLOAD = {
  predictions: [
    { t: "2026-07-21 00:52", v: "0.133", type: "L" },
    { t: "2026-07-21 06:45", v: "0.697", type: "H" },
    { t: "2026-07-21 13:19", v: "0.018", type: "L" },
    { t: "2026-07-21 19:31", v: "0.686", type: "H" },
  ],
};

/** NOAA's `mdapi` record for 8723583, trimmed to the fields the parser reads. */
const STATION_PAYLOAD = {
  stations: [{ name: "Carysfort Reef", state: "FL", lat: 25.2217, lng: -80.2117 }],
};

/** NOAA's two endpoints behind one mock, so the station parser never reads a predictions payload. */
function noaaFetcher(stationPayload: unknown = STATION_PAYLOAD) {
  return vi
    .fn()
    .mockImplementation(async (url: string) =>
      String(url).includes("/mdapi/")
        ? new Response(JSON.stringify(stationPayload))
        : new Response(JSON.stringify(NOAA_PAYLOAD)),
    );
}

const site = (name: string, tideStationId: string | null, preference: "any" | "slack" = "any") => ({
  name,
  tideStationId,
  tidePreference: preference,
  expectedBottomTimeMinutes: null,
});

/** An hour before the seeded departure, so the sailed guard does not fire. */
const BEFORE_DEPARTURE = new Date("2026-07-21T11:00:00Z");

describe("tideWindowsForDeparture", () => {
  it("reads each stationed dive at its own arrival and skips the rest", async () => {
    const fetcher = noaaFetcher();
    // 8:00 AM Key Largo in July is 12:00Z; dive one arrives 12:20Z (ebb toward
    // the 13:19 low), dive two at 14:05Z (flood, inside no slack window).
    const windows = await tideWindowsForDeparture({
      startsAt: new Date("2026-07-21T12:00:00Z"),
      now: BEFORE_DEPARTURE,
      plannedDives: 3,
      diveMode: "boat",
      dives: [
        { diveNumber: 1, travelMinutes: null, site: site("Molasses Reef", "8723583") },
        { diveNumber: 2, travelMinutes: null, site: site("French Reef", null) },
        { diveNumber: 3, travelMinutes: null, site: site("Spiegel Grove", "8723583", "slack") },
      ],
      rhythm: DEFAULT_DOCK_DAY_RHYTHM,
      timeZone: "America/New_York",
      fetcher,
    });
    expect(windows.map((entry) => [entry.diveNumber, entry.siteName, entry.window.phase])).toEqual([
      [1, "Molasses Reef", "ebb"],
      [3, "Spiegel Grove", "flood"],
    ]);
    expect(windows[0]?.arrival.toISOString()).toBe("2026-07-21T12:20:00.000Z");
    expect(windows[1]?.preference).toBe("slack");
    expect(windows.map((entry) => entry.stationLabel)).toEqual([
      "Carysfort Reef, FL",
      "Carysfort Reef, FL",
    ]);
    // One station, one local day: each of NOAA's two endpoints is asked once.
    const asked = fetcher.mock.calls.map((call) => String(call[0]));
    expect(asked).toHaveLength(2);
    const predictions = asked.find((url) => !url.includes("/mdapi/"));
    expect(new URL(predictions ?? "").searchParams.get("begin_date")).toBe("20260720");
    expect(asked.some((url) => url.endsWith("/stations/8723583.json"))).toBe(true);
  });

  it("leaves the tide sentence standing when the station lookup answers nothing", async () => {
    const fetcher = vi
      .fn()
      .mockImplementation(async (url: string) =>
        String(url).includes("/mdapi/")
          ? new Response("down", { status: 503 })
          : new Response(JSON.stringify(NOAA_PAYLOAD)),
      );
    const windows = await tideWindowsForDeparture({
      startsAt: new Date("2026-07-21T12:00:00Z"),
      now: BEFORE_DEPARTURE,
      plannedDives: 1,
      diveMode: "boat",
      dives: [{ diveNumber: 1, travelMinutes: null, site: site("Molasses Reef", "8723583") }],
      rhythm: DEFAULT_DOCK_DAY_RHYTHM,
      timeZone: "America/New_York",
      fetcher,
    });
    expect(windows).toHaveLength(1);
    expect(windows[0]?.window.phase).toBe("ebb");
    expect(windows[0]?.stationLabel).toBeNull();
  });

  /** Each seam is bounded at four seconds; asked without awaiting, a serial version has issued only one. */
  it("asks NOAA's two endpoints in the same breath, never one after the other", async () => {
    const asked: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetcher = vi.fn().mockImplementation(async (url: string) => {
      asked.push(String(url));
      await gate;
      return new Response(
        JSON.stringify(String(url).includes("/mdapi/") ? STATION_PAYLOAD : NOAA_PAYLOAD),
      );
    });
    const pending = tideWindowsForDeparture({
      startsAt: new Date("2026-07-21T12:00:00Z"),
      now: BEFORE_DEPARTURE,
      plannedDives: 1,
      diveMode: "boat",
      dives: [{ diveNumber: 1, travelMinutes: null, site: site("Molasses Reef", "8723583") }],
      rhythm: DEFAULT_DOCK_DAY_RHYTHM,
      timeZone: "America/New_York",
      fetcher,
    });

    expect(asked).toHaveLength(2);
    release();
    await expect(pending).resolves.toMatchObject([{ stationLabel: "Carysfort Reef, FL" }]);
  });

  it("is empty when no site has a station, without touching the network", async () => {
    const fetcher = vi.fn();
    await expect(
      tideWindowsForDeparture({
        startsAt: new Date("2026-07-21T12:00:00Z"),
        now: BEFORE_DEPARTURE,
        plannedDives: 2,
        diveMode: "boat",
        dives: [{ diveNumber: 1, travelMinutes: null, site: site("Molasses Reef", null) }],
        rhythm: DEFAULT_DOCK_DAY_RHYTHM,
        timeZone: "America/New_York",
        fetcher,
      }),
    ).resolves.toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("says nothing for a dive whose station answers nothing", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("down", { status: 503 }));
    await expect(
      tideWindowsForDeparture({
        startsAt: new Date("2026-07-21T12:00:00Z"),
        now: BEFORE_DEPARTURE,
        plannedDives: 1,
        diveMode: "boat",
        dives: [{ diveNumber: 1, travelMinutes: null, site: site("Molasses Reef", "8723583") }],
        rhythm: DEFAULT_DOCK_DAY_RHYTHM,
        timeZone: "America/New_York",
        fetcher,
      }),
    ).resolves.toEqual([]);
  });

  /** These sentences are present tense, a live claim about where a sailed boat is. */
  it("says nothing about a departure that has already sailed", async () => {
    const fetcher = vi.fn();
    const windows = await tideWindowsForDeparture({
      startsAt: new Date("2026-07-21T12:00:00Z"),
      now: new Date("2026-07-21T18:00:00Z"),
      plannedDives: 2,
      diveMode: "boat",
      dives: [{ diveNumber: 1, travelMinutes: null, site: site("Molasses Reef", "8723583") }],
      rhythm: DEFAULT_DOCK_DAY_RHYTHM,
      timeZone: "America/New_York",
      fetcher,
    });
    expect(windows).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  /**
   * The add panel's composer asks about a departure still being typed. Its 8:30 local default is
   * 12:30Z, one late-arrival buffer before the e2e clock's 13:30Z.
   */
  it("still answers for a proposed departure whose start time has passed", async () => {
    const fetcher = noaaFetcher();
    const windows = await tideWindowsForDeparture({
      startsAt: new Date("2026-07-21T12:30:00Z"),
      now: new Date("2026-07-21T13:30:00Z"),
      proposed: true,
      plannedDives: 1,
      diveMode: "boat",
      dives: [{ diveNumber: 1, travelMinutes: null, site: site("Molasses Reef", "8723583") }],
      rhythm: DEFAULT_DOCK_DAY_RHYTHM,
      timeZone: "America/New_York",
      fetcher,
    });
    expect(windows).toHaveLength(1);
    expect(fetcher).toHaveBeenCalled();
  });

  /** `plannedDives` totals every day, so a day-two dive would get a day-one arrival instant. */
  it("refuses a multi-day departure rather than placing its dives on day one", async () => {
    const fetcher = vi.fn();
    const windows = await tideWindowsForDeparture({
      startsAt: new Date("2026-07-21T12:00:00Z"),
      now: BEFORE_DEPARTURE,
      plannedDives: 4,
      diveMode: "boat",
      scheduleDayCount: 2,
      dives: [{ diveNumber: 1, travelMinutes: null, site: site("Molasses Reef", "8723583") }],
      rhythm: DEFAULT_DOCK_DAY_RHYTHM,
      timeZone: "America/New_York",
      fetcher,
    });
    expect(windows).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("oneWindowPerSite", () => {
  it("keeps the first dive's reading when a departure dives one site twice", () => {
    const windows = [
      { diveNumber: 1, siteName: "Molasses Reef" },
      { diveNumber: 2, siteName: "Molasses Reef" },
      { diveNumber: 3, siteName: "French Reef" },
    ];
    expect(oneWindowPerSite(windows).map((entry) => entry.diveNumber)).toEqual([1, 3]);
  });

  it("keeps every reading when each dive is a different site", () => {
    const windows = [
      { diveNumber: 1, siteName: "Molasses Reef" },
      { diveNumber: 2, siteName: "French Reef" },
    ];
    expect(oneWindowPerSite(windows)).toEqual(windows);
  });
});
