import { describe, expect, it } from "vitest";
import {
  boatToName,
  conditionsChangedSinceBooking,
  DEFAULT_DOCK_DAY_RHYTHM,
  type DockDayRhythm,
  dockDayOffsets,
  dockDayTimeline,
  exposureSuitFor,
  packingConfidence,
  packsLogbook,
  parseDockDayRhythm,
  rentalPriceLabel,
  siteFit,
} from "./diver-planning";

const rhythm = (overrides: Partial<DockDayRhythm> = {}): DockDayRhythm => ({
  ...DEFAULT_DOCK_DAY_RHYTHM,
  ...overrides,
});

/** `step` alone loses the difference between Dive 1 and Dive 2 — keep both. */
const beats = (entries: Array<{ step: string; number?: number }>) =>
  entries.map(({ step, number }) => (number === undefined ? step : `${step}${number}`));

describe("dock-day rhythm", () => {
  const start = new Date("2026-07-18T12:00:00Z");
  const end = new Date("2026-07-18T17:00:00Z");

  it("gives dock times relative to the trip start", () => {
    expect(dockDayTimeline({ startsAt: start, rhythm: rhythm() })[0]?.at.toISOString()).toBe(
      "2026-07-18T11:30:00.000Z",
    );
  });

  it("uses the shop's dock call time for the arrival step", () => {
    const timeline = dockDayTimeline({ startsAt: start, rhythm: rhythm({ dockCallMinutes: 45 }) });
    expect(timeline[0]?.at.toISOString()).toBe("2026-07-18T11:15:00.000Z");
  });

  it("never lets a dock beat land before the diver was asked to arrive", () => {
    // A 10-minute call with a 30-minute briefing is a shop typing a day that
    // doesn't fit; the briefing clamps onto the arrival rather than preceding it.
    const short = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm({ dockCallMinutes: 10, briefingMinutes: 30 }),
    });
    expect(short[0]?.step).toBe("arrive");
    expect(short[1]?.step).toBe("briefing");
    expect(short[1]?.at.getTime()).toBeGreaterThanOrEqual(short[0]?.at.getTime() ?? 0);
  });

  it("lays the water half out from the shop's own durations, in order", () => {
    const timeline = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
    });
    expect(beats(timeline)).toEqual([
      "arrive",
      "briefing",
      // The ride out belongs to the departure (below); only a run between
      // sites is a beat of its own.
      "departure",
      "dive1",
      "surfaceInterval1",
      "dive2",
      "return",
    ]);
    // 20 min out, 45 min under, 60 min on the surface: dive two starts at 2:05.
    expect(timeline[5]?.at.toISOString()).toBe("2026-07-18T14:05:00.000Z");
  });

  it("folds the ride out into the departure, so one minute is one row", () => {
    // "7:00 AM Departure" over "7:00 AM Ride out to the site" read as two
    // things at once.
    const timeline = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
    });
    const departure = timeline.find(({ step }) => step === "departure");
    expect(departure?.rideMinutes).toBe(20);
    expect(new Set(timeline.map(({ at }) => at.getTime())).size).toBe(timeline.length);
    expect(timeline.find(({ step }) => step === "dive")?.at.toISOString()).toBe(
      "2026-07-18T12:20:00.000Z",
    );
    expect(timeline.at(-1)?.at).toEqual(end);
  });

  it("names no ride when the day stops at the dock", () => {
    const docks = dockDayTimeline({ startsAt: start, rhythm: rhythm() });
    expect(docks.find(({ step }) => step === "departure")?.rideMinutes).toBeUndefined();
    // Nor when the first dive does not fit the window the shop sold.
    const tight = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: new Date("2026-07-18T12:10:00Z"),
      plannedDives: 2,
    });
    expect(tight.find(({ step }) => step === "departure")?.rideMinutes).toBeUndefined();
  });

  it("gives a one-dive trip no surface interval", () => {
    const timeline = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 1,
    });
    expect(beats(timeline)).not.toContain("surfaceInterval1");
    expect(beats(timeline)).toContain("dive1");
  });

  it("drops the beats a shop turned off rather than stacking them on departure", () => {
    // Briefs on the boat, kits up on board, walks in off the beach.
    const shore = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm({ briefingMinutes: 0, gearSetupMinutes: 0, boatRideMinutes: 0 }),
      endsAt: end,
      plannedDives: 2,
    });
    expect(beats(shore)).toEqual([
      "arrive",
      "departure",
      "dive1",
      "surfaceInterval1",
      "dive2",
      "return",
    ]);
    // Dive one starts the moment they go in, not at some fabricated third.
    expect(shore[2]?.at).toEqual(start);
  });

  it("shows a set-up beat when the shop kits up at the dock", () => {
    const timeline = dockDayTimeline({ startsAt: start, rhythm: rhythm({ gearSetupMinutes: 25 }) });
    expect(beats(timeline)).toEqual(["arrive", "gearSetup", "briefing", "departure"]);
  });

  it("never prints a beat the published return time has already passed", () => {
    // A fourth dive does not fit a five-hour window at this shop's numbers; the
    // return the shop sold wins, and the page does not argue with itself.
    const timeline = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 4,
    });
    expect(beats(timeline)).toContain("dive3");
    expect(beats(timeline)).not.toContain("dive4");
    // ...and the surface interval that was leading into dive four goes with it,
    // rather than sitting at the end of the day with nothing after it.
    expect(beats(timeline).at(-2)).toBe("dive3");
    expect(timeline.every(({ at }) => at <= end)).toBe(true);
    expect(timeline.at(-1)?.at).toEqual(end);
  });

  it("renders only the dock beats when there is no return to bound the day", () => {
    expect(beats(dockDayTimeline({ startsAt: start, rhythm: rhythm() }))).toEqual([
      "arrive",
      "briefing",
      "departure",
    ]);
  });

  it("previews the same shape Settings shows, without inventing a return", () => {
    const preview = dockDayOffsets(rhythm(), 2);
    expect(preview[0]).toEqual({ step: "arrive", minutesFromDeparture: -30 });
    expect(beats(preview)).not.toContain("return");
  });
});

describe("a day that never leaves the shore", () => {
  const start = new Date("2026-07-18T12:00:00Z");
  const end = new Date("2026-07-18T17:00:00Z");

  it("drops the ride out, because a shore diver walks to the water", () => {
    const afloat = beats(dockDayOffsets(rhythm(), 2, undefined, undefined, "boat"));
    const ashore = beats(dockDayOffsets(rhythm(), 2, undefined, undefined, "shore"));
    expect(afloat).toContain("boatRide1");
    expect(ashore).not.toContain("boatRide1");
    // Everything else survives: the same arrival, briefing and two dives.
    expect(ashore).toEqual([
      "arrive",
      "briefing",
      "departure",
      "dive1",
      "surfaceInterval1",
      "dive2",
    ]);
  });

  it("never names a ride between dives either, however long the shop's leg is", () => {
    // A 90-minute leg beats the 60-minute interval and would take the window's
    // name on a boat. On a beach there is no leg to take it.
    // Zero-indexed by leg: entry 1 is the run before dive 2.
    const legs = [20, 90];
    const afloat = beats(dockDayOffsets(rhythm(), 2, undefined, legs, "boat"));
    const ashore = beats(dockDayOffsets(rhythm(), 2, undefined, legs, "shore"));
    expect(afloat).toContain("boatRide2");
    expect(ashore).not.toContain("boatRide2");
    expect(ashore).toContain("surfaceInterval1");
  });

  it("treats a pool session the same way", () => {
    const pool = beats(dockDayOffsets(rhythm(), 1, undefined, undefined, "pool"));
    expect(pool.some((beat) => beat.startsWith("boatRide"))).toBe(false);
  });

  it("still bounds the water half at the published return", () => {
    // The truncation rule is about the trip's own window, not about the hull —
    // a shore day that overruns its stated return must still stop at it.
    const tight = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm({ bottomTimeMinutes: 200 }),
      endsAt: end,
      plannedDives: 3,
      diveMode: "shore",
    });
    expect(tight.every((entry) => entry.at <= end)).toBe(true);
    expect(beats(tight)).not.toContain("dive3");
  });

  it("defaults to a boat when nobody says otherwise", () => {
    // Every existing call site and every trip row predates this argument, and
    // `trips.dive_mode` defaults to boat — so the omitted case must not change.
    expect(beats(dockDayOffsets(rhythm(), 2))).toEqual(
      beats(dockDayOffsets(rhythm(), 2, undefined, undefined, "boat")),
    );
  });
});

describe("parsing a submitted rhythm", () => {
  const complete = {
    dockCallMinutes: "30",
    gearSetupMinutes: "0",
    briefingMinutes: "15",
    boatRideMinutes: "20",
    bottomTimeMinutes: "45",
    surfaceIntervalMinutes: "60",
  };

  it("accepts a complete, in-range submission", () => {
    expect(parseDockDayRhythm(complete)).toEqual(DEFAULT_DOCK_DAY_RHYTHM);
  });

  it("refuses the whole save rather than clamping one bad field", () => {
    expect(parseDockDayRhythm({ ...complete, bottomTimeMinutes: "0" })).toBeNull();
    expect(parseDockDayRhythm({ ...complete, dockCallMinutes: "1000" })).toBeNull();
    expect(parseDockDayRhythm({ ...complete, briefingMinutes: "12.5" })).toBeNull();
    expect(parseDockDayRhythm({ ...complete, boatRideMinutes: "-5" })).toBeNull();
  });

  it("refuses a partial post, since the beats are validated against each other", () => {
    expect(parseDockDayRhythm({ dockCallMinutes: "30" })).toBeNull();
  });
});

describe("a dive site's own time in the water", () => {
  const start = new Date("2026-07-18T12:00:00Z");
  const end = new Date("2026-07-18T18:00:00Z");

  // The reason this exists: a two-tank morning routinely visits a wall the
  // shop runs at 30 minutes and a shallow reef it runs at 60, and one
  // shop-wide number told the diver the wrong time on whichever it was not.
  it("counts each dive at its own site's minutes", () => {
    const timeline = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
      siteBottomTimes: [30, 60],
    });
    const dive2 = timeline.find((beat) => beat.step === "dive" && beat.number === 2);
    // Departure + 20 boat ride + 30 (this site) + 60 surface interval.
    expect(dive2?.at.toISOString()).toBe("2026-07-18T13:50:00.000Z");
  });

  it("falls back to the shop's figure for a dive whose site names none", () => {
    const withOverride = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
      siteBottomTimes: [null, 60],
    });
    const shopOnly = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
    });
    const at = (entries: ReturnType<typeof dockDayTimeline>) =>
      entries.find((beat) => beat.step === "dive" && beat.number === 2)?.at.toISOString();
    // Dive 1 named nothing, so dive 2 starts exactly where it always did.
    expect(at(withOverride)).toBe(at(shopOnly));
  });

  // Absent, short, and zero-ish lists all mean "nothing to say about this
  // dive" rather than "a dive of no length".
  it("ignores a list that runs out, and a nonsense figure inside it", () => {
    const short = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
      siteBottomTimes: [30],
    });
    const zero = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
      siteBottomTimes: [30, 0],
    });
    expect(beats(short)).toEqual(beats(zero));
    const dive2 = short.find((beat) => beat.step === "dive" && beat.number === 2);
    expect(dive2?.at.toISOString()).toBe("2026-07-18T13:50:00.000Z");
  });

  it("shows through to the preview Settings renders, not only to a departure", () => {
    const offsets = dockDayOffsets(rhythm(), 2, [30, 60]);
    const dive2 = offsets.find((beat) => beat.step === "dive" && beat.number === 2);
    expect(dive2?.minutesFromDeparture).toBe(20 + 30 + 60);
  });
});

/**
 * The reason this exists: a departure is dock -> A -> B -> dock, and the legs
 * are order-dependent — A->B is not B->A when the sites sit on different parts
 * of the reef line. One number per trip could only be wrong in a way that
 * varied per departure (ADR 20260815-per-leg-travel-minutes).
 */
describe("a departure's own legs", () => {
  const start = new Date("2026-07-18T12:00:00Z");
  const end = new Date("2026-07-18T20:00:00Z");
  const diveAt = (entries: ReturnType<typeof dockDayTimeline>, number: number) =>
    entries.find((beat) => beat.step === "dive" && beat.number === number)?.at.toISOString();

  it("rides out on the trip's own first leg rather than the shop's usual one", () => {
    // Ten minutes to the house reef, not the shop's habitual twenty.
    const timeline = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
      legTravelTimes: [10],
    });
    expect(diveAt(timeline, 1)).toBe("2026-07-18T12:10:00.000Z");
  });

  it("leaves a leg the trip says nothing about on the shop's own figure", () => {
    // The whole no-regression promise: a departure that states one leg must not
    // read worse than one that states none.
    const partial = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
      legTravelTimes: [10, null],
    });
    const empty = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
    });
    expect(beats(partial)).toEqual(beats(empty));
    // Only the leg that was stated moved: dive 2 is still 45 under + 60 up.
    expect(diveAt(partial, 2)).toBe("2026-07-18T13:55:00.000Z");
    expect(diveAt(empty, 2)).toBe("2026-07-18T14:05:00.000Z");
  });

  it("changes nothing at all for a shop that has filled nothing in", () => {
    const before = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 3,
    });
    const after = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 3,
      legTravelTimes: [null, undefined],
    });
    expect(after).toEqual(before);
  });

  it("runs to the next site inside the surface interval it fits in", () => {
    // Twenty-five minutes across the reef, under a sixty-minute interval: the
    // boat moves while the divers sit it out, so the day does not grow.
    const timeline = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
      legTravelTimes: [20, 25],
    });
    expect(diveAt(timeline, 2)).toBe(
      diveAt(
        dockDayTimeline({ startsAt: start, rhythm: rhythm(), endsAt: end, plannedDives: 2 }),
        2,
      ),
    );
    expect(beats(timeline)).toContain("surfaceInterval1");
  });

  it("lets a run longer than the interval push the next dive out, and name itself", () => {
    // Ninety minutes out to the wall under a sixty-minute interval: the run is
    // the dominant fact about that window, so it is what the diver reads.
    const timeline = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
      legTravelTimes: [20, 90],
    });
    expect(beats(timeline)).toEqual([
      "arrive",
      "briefing",
      "departure",
      "dive1",
      "boatRide2",
      "dive2",
      "return",
    ]);
    // 20 out + 45 under + 90 across, rather than the 60 it would have been.
    expect(diveAt(timeline, 2)).toBe("2026-07-18T14:35:00.000Z");
  });

  it("honors a stated zero, which a bottom time deliberately does not", () => {
    // Same site twice, or a walk-in entry: `0` is an answer here, so the ride
    // out drops rather than falling back to the shop's twenty minutes.
    const timeline = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
      legTravelTimes: [0],
    });
    expect(timeline.find(({ step }) => step === "departure")?.rideMinutes).toBeUndefined();
    expect(diveAt(timeline, 1)).toBe(start.toISOString());
  });

  it("ignores a nonsense leg rather than laying out a negative run", () => {
    const nonsense = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
      legTravelTimes: [-5, 12.5],
    });
    expect(nonsense).toEqual(
      dockDayTimeline({ startsAt: start, rhythm: rhythm(), endsAt: end, plannedDives: 2 }),
    );
  });

  it("still lets the published return time truncate a day the legs made too long", () => {
    // Two hours out and two hours back across is a day this window cannot hold.
    const short = new Date("2026-07-18T15:00:00Z");
    const timeline = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: short,
      plannedDives: 2,
      legTravelTimes: [120, 120],
    });
    // The second run is walked back off the tail with the dive it existed for,
    // rather than sitting at the end as a boat that set off and gave up.
    expect(beats(timeline)).toEqual(["arrive", "briefing", "departure", "dive1", "return"]);
    expect(timeline.every(({ at }) => at <= short)).toBe(true);
  });
});

describe("booking delight planning", () => {
  it("explains site fit from evidence without turning it into a gate", () => {
    expect(
      siteFit({
        difficultyLevel: "advanced",
        depthRange: "25–30 m",
        currentNote: "strong current",
      }).tone,
    ).toBe("demanding");
    expect(
      siteFit({ difficultyLevel: "beginner", depthRange: "8–12 m", currentNote: "gentle" }).tone,
    ).toBe("welcoming");
    // No published facts at all is its own answer, never a guess either way.
    expect(siteFit({ difficultyLevel: null, depthRange: null, currentNote: null }).tone).toBe(
      "unknown",
    );
  });

  it("reads depth off the recorded numbers, not off prose the shop may have typed in another unit", () => {
    // 30 m is where an Open Water ceiling ends; the deepest point speaks for the site.
    expect(
      siteFit({ difficultyLevel: null, depthRange: null, currentNote: null, maxDepthMeters: 30 })
        .tone,
    ).toBe("demanding");
    // 100 ft typed by a feet shop is 30.48 m.
    expect(
      siteFit({ difficultyLevel: null, depthRange: null, currentNote: null, maxDepthMeters: 30.48 })
        .tone,
    ).toBe("demanding");
    expect(
      siteFit({ difficultyLevel: null, depthRange: null, currentNote: null, maxDepthMeters: 18 })
        .tone,
    ).toBe("unknown");
    // A chosen difficulty still outranks the number.
    expect(
      siteFit({
        difficultyLevel: "beginner",
        depthRange: null,
        currentNote: null,
        maxDepthMeters: 40,
      }).tone,
    ).toBe("welcoming");
  });

  it("takes the shop's chosen difficulty over what the free text hints", () => {
    // The regression the code half of this change exists for: the sniff reads
    // text the shop wrote for another purpose, and a gentle reef whose current
    // note mentions a deep channel used to read as demanding with nothing able
    // to take it back. A chosen level now settles it.
    expect(
      siteFit({
        difficultyLevel: "beginner",
        depthRange: "8–12 m",
        currentNote: "watch the deep channel on the swim back",
      }).tone,
    ).toBe("welcoming");
    // A site recorded just under 30 m whose kept note crosses it still reads demanding.
    expect(
      siteFit({
        difficultyLevel: null,
        depthRange: "20–30 m",
        currentNote: null,
        maxDepthMeters: 29.7,
      }).tone,
    ).toBe("demanding");
    // …and with no level chosen, the sniff still has the last word.
    expect(
      siteFit({
        difficultyLevel: null,
        depthRange: "8–12 m",
        currentNote: "watch the deep channel on the swim back",
      }).tone,
    ).toBe("demanding");
  });

  it("separates what a diver brings from requested rental gear", () => {
    const plan = packingConfidence({
      shopItems: ["Swimsuit", "Certification card"],
      rental: {
        rentsBcd: true,
        rentsWetsuit: false,
      },
    });
    expect(plan.bring).toContain("Swimsuit");
    expect(plan.rented).toEqual(["bcd"]);
  });

  it("rents nothing off a row that only carries the diver's note", () => {
    // `rental_fit_profiles` has a second writer — the note,
    // saved on its own. Every `rents_*` column defaults to true, so a diver who
    // typed one sentence and never opened the gear form would otherwise be told
    // the shop has a full kit waiting for them.
    const plan = packingConfidence({
      shopItems: ["Swimsuit"],
      rental: {
        rentsBcd: true,
        rentsWetsuit: true,
        fitStatedAt: null,
      },
    });
    expect(plan.rented).toEqual([]);
    expect(plan.bring).toContain("Swimsuit");
  });

  it("still rents off a fit built without the marker, so no real diver is dropped", () => {
    expect(packingConfidence({ shopItems: [], rental: { rentsBcd: true } }).rented).toEqual([
      "bcd",
    ]);
  });

  it("does not promise free weights when the charter offers them as a rental", () => {
    expect(
      packingConfidence({
        shopItems: [],
        rental: { rentsWeights: true },
        briefs: true,
        courseIncluded: [],
        rentedAtShop: ["weights"],
      }).provided,
    ).toEqual(["tanks", "crewBriefing"]);
    expect(
      packingConfidence({
        shopItems: [],
        rental: null,
        briefs: false,
        courseIncluded: [],
        rentedAtShop: ["weights"],
      }).provided,
    ).toEqual(["tanks"]);
    expect(
      packingConfidence({
        shopItems: [],
        rental: null,
        briefs: true,
        courseIncluded: ["weights"],
        rentedAtShop: ["weights"],
      }).provided,
    ).toEqual(["tanksAndWeights", "instructorBriefing"]);
  });

  it("gives every diver the same fixed provided-item codes", () => {
    expect(packingConfidence({ shopItems: [], rental: null }).provided).toEqual([
      "tanksAndWeights",
      "crewBriefing",
    ]);
  });

  it("stops promising a briefing to a shop that doesn't run one", () => {
    expect(packingConfidence({ shopItems: [], rental: null, briefs: false }).provided).toEqual([
      "tanksAndWeights",
    ]);
  });

  it("names the scuba unit on a course whose fee includes it, and leaves personal gear to bring (ideas item 16)", () => {
    const packing = packingConfidence({
      shopItems: ["Towel"],
      rental: null,
      briefs: false,
      courseIncluded: ["bcd", "regulator", "weights"],
    });
    expect(packing.provided).toEqual(["scubaUnit", "instructorBriefing"]);
    expect(packing.providedKinds).toEqual([]);
    expect(packing.bringPersonal).toEqual(["mask", "fins", "snorkel", "boots"]);
    expect(packing.bring).toEqual(["Towel"]);
  });

  // A course fee can cover more than the scuba unit, or less.
  it("takes mask and fins off Bring when the fee includes them, and names the extra kinds provided", () => {
    const packing = packingConfidence({
      shopItems: [],
      rental: null,
      briefs: true,
      courseIncluded: ["bcd", "regulator", "weights", "wetsuit", "mask", "fins"],
    });
    expect(packing.provided).toEqual(["scubaUnit", "instructorBriefing"]);
    expect(packing.providedKinds).toEqual(["wetsuit", "mask", "fins"]);
    // Boots stay: whether a suit or fins come with boots is the shop's to say.
    expect(packing.bringPersonal).toEqual(["snorkel", "boots"]);
  });

  it("provides explicit personal kit without asking the student to bring it or renting it", () => {
    const packing = packingConfidence({
      shopItems: [],
      rental: null,
      briefs: true,
      courseIncluded: ["mask", "fins"],
      rentedAtShop: [],
      includedPersonalGear: ["snorkel", "boots"],
    });
    expect(packing.bringPersonal).toEqual([]);
    expect(packing.providedPersonal).toEqual(["snorkel", "boots"]);
    expect(packing.rented).toEqual([]);
    expect(packing.providedKinds).toEqual(["mask", "fins"]);
  });

  it("supports personal-kit-only inclusions without inventing included scuba equipment", () => {
    const packing = packingConfidence({
      shopItems: [],
      rental: null,
      briefs: false,
      courseIncluded: [],
      rentedAtShop: ["weights"],
      includedPersonalGear: ["snorkel"],
    });
    expect(packing.bringPersonal).toEqual(["mask", "fins", "boots"]);
    expect(packing.providedPersonal).toEqual(["snorkel"]);
    expect(packing.provided).toEqual(["tanks", "instructorBriefing"]);
    expect(packing.providedKinds).toEqual([]);
  });

  it("promises no scuba unit when the fee includes only part of it", () => {
    const packing = packingConfidence({
      shopItems: [],
      rental: null,
      briefs: true,
      courseIncluded: ["wetsuit", "weights"],
    });
    expect(packing.provided).toEqual(["tanksAndWeights", "instructorBriefing"]);
    expect(packing.providedKinds).toEqual(["wetsuit"]);
    expect(packing.bringPersonal).toEqual(["mask", "fins", "snorkel", "boots"]);
  });

  it("promises only tanks when the fee leaves the weights out, which /ready then prices", () => {
    const packing = packingConfidence({
      shopItems: [],
      rental: null,
      briefs: true,
      courseIncluded: ["bcd", "wetsuit"],
    });
    expect(packing.provided).toEqual(["tanks", "instructorBriefing"]);
    expect(packing.providedKinds).toEqual(["bcd", "wetsuit"]);
  });

  it("lists nothing the course provides on an ordinary departure", () => {
    expect(packingConfidence({ shopItems: [], rental: null }).providedKinds).toEqual([]);
  });

  it("asks nobody to bring personal gear on an ordinary departure", () => {
    expect(packingConfidence({ shopItems: ["Towel"], rental: null }).bringPersonal).toEqual([]);
  });

  // A course student with no certification has no dives
  // to log yet. Decided by the shop's flag and the facts, never by finding
  // "Logbook" in a list.
  it("suggests a logbook to every diver on a charter when the shop does", () => {
    expect(
      packsLogbook({ shopSuggests: true, courseSession: false, holdsCertification: false }),
    ).toBe(true);
    expect(
      packsLogbook({ shopSuggests: true, courseSession: false, holdsCertification: true }),
    ).toBe(true);
  });

  it("keeps the logbook for a certified diver on a course", () => {
    expect(
      packsLogbook({ shopSuggests: true, courseSession: true, holdsCertification: true }),
    ).toBe(true);
  });

  it("leaves the logbook off for a student with no certification on any course", () => {
    expect(
      packsLogbook({ shopSuggests: true, courseSession: true, holdsCertification: false }),
    ).toBe(false);
  });

  it("never suggests a logbook the shop has switched off", () => {
    expect(
      packsLogbook({ shopSuggests: false, courseSession: false, holdsCertification: true }),
    ).toBe(false);
  });

  it("names the boat on a charter and on no course session", () => {
    expect(boatToName({ boatId: "boat-1", course: null })).toBe("boat-1");
    expect(boatToName({ boatId: "boat-1", course: { id: "c" } })).toBeNull();
    expect(boatToName({ boatId: null, course: null })).toBeNull();
  });

  // Only extras are priced once the fee covers the dive gear.
  it("calls the priced rentals extras when a course fee covers every core kind the shop rents", () => {
    expect(
      rentalPriceLabel({
        courseSession: true,
        offered: ["mask", "bcd", "gopro"],
        included: ["mask", "bcd"],
      }),
    ).toBe("extras");
  });

  it("calls them rental gear on a charter, or when the course leaves a core kind out", () => {
    expect(
      rentalPriceLabel({ courseSession: false, offered: ["mask", "gopro"], included: [] }),
    ).toBe("rental");
    expect(
      rentalPriceLabel({
        courseSession: true,
        offered: ["mask", "bcd", "gopro"],
        included: ["mask"],
      }),
    ).toBe("rental");
  });

  it("turns a water temperature into the suit most divers want", () => {
    // A reading is a number a diver has to translate; this is the
    // translation. Bands are the ordinary recreational rule of thumb, read
    // warmest-first so a reading takes the first band it clears.
    expect(exposureSuitFor(30)).toBe("swimwear");
    expect(exposureSuitFor(29)).toBe("swimwear");
    expect(exposureSuitFor(28)).toBe("shorty");
    expect(exposureSuitFor(25)).toBe("shorty");
    expect(exposureSuitFor(24)).toBe("wetsuit5mm");
    expect(exposureSuitFor(21)).toBe("wetsuit5mm");
    expect(exposureSuitFor(20)).toBe("wetsuit7mm");
    expect(exposureSuitFor(17)).toBe("wetsuit7mm");
    expect(exposureSuitFor(16)).toBe("drysuit");
  });

  it("answers for water no recreational diver would call ordinary", () => {
    // The entry form accepts -2°C to 40°C (src/lib/sites/temperature-units.ts), so
    // both ends have to land somewhere rather than fall off the table.
    expect(exposureSuitFor(-2)).toBe("drysuit");
    expect(exposureSuitFor(40)).toBe("swimwear");
  });

  it("only calls a newer crew briefing a change", () => {
    const booked = new Date("2026-07-18T10:00:00Z");
    expect(conditionsChangedSinceBooking(new Date("2026-07-18T11:00:00Z"), booked)).toBe(true);
    expect(conditionsChangedSinceBooking(booked, booked)).toBe(false);
  });
});

/**
 * **Autumn fall-back day, America/New_York, 2026-11-01**: the
 * dock-day beats are instants, so a departure in the repeated 01:00 hour lays
 * them out in elapsed minutes before it, not wall-clock minutes.
 */
describe("dock-day rhythm on the fall-back day", () => {
  it("puts the arrival an elapsed dock call before a 01:15 EST departure", () => {
    // 01:15 EST is the second pass through the hour; 60 elapsed minutes before
    // is 01:15 EDT, not 00:15 EDT.
    const start = new Date("2026-11-01T06:15:00.000Z");
    const [arrive] = dockDayTimeline({ startsAt: start, rhythm: rhythm({ dockCallMinutes: 60 }) });
    expect(arrive?.step).toBe("arrive");
    expect(arrive?.at.toISOString()).toBe("2026-11-01T05:15:00.000Z");
  });

  it("keeps the water half in elapsed minutes across the change", () => {
    // Sails 01:30 EDT; the dive-two beat lands 2h05 after, on the far side of
    // the change: 05:30Z + 2h05 = 07:35Z = 02:35 EST (wall-clock arithmetic
    // would say 03:35).
    const start = new Date("2026-11-01T05:30:00.000Z");
    const end = new Date("2026-11-01T10:30:00.000Z");
    const timeline = dockDayTimeline({
      startsAt: start,
      rhythm: rhythm(),
      endsAt: end,
      plannedDives: 2,
    });
    const dive2 = timeline.find((beat) => beat.step === "dive" && beat.number === 2);
    expect(dive2?.at.toISOString()).toBe("2026-11-01T07:35:00.000Z");
  });
});
