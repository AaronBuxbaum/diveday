import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type CrewRollCallSubject, rollCallCompleteness } from "@/lib/boarding/manifests";
import {
  liveStageOf,
  TRIP_STAGES,
  type TripStage,
  type TripStageReading,
} from "@/lib/trips/trip-stages";
import {
  assembleDayCloseout,
  assembleEveningClose,
  type CloseoutRollCallGap,
  type CloseoutTripInput,
  dayTakings,
} from "./closeout";

const TZ = "America/New_York";
// A fixed evening instant: 17:30 shop-local on 2026-08-04 (EDT, UTC-4).
const now = new Date("2026-08-04T21:30:00Z");
const HOUR = 60 * 60 * 1000;

/** Two crew, both counted back — the ordinary shape of a finished departure. */
const CREW_COUNTED_BACK: CrewRollCallSubject[] = [
  { rollCall: { state: "boarded" } },
  { rollCall: { state: "boarded" } },
];

function trip(overrides: Partial<CloseoutTripInput> & { tripId: string }): CloseoutTripInput {
  const booked = overrides.booked ?? 8;
  return {
    title: "Two-Tank Reef",
    // Sailed 07:30 local, home 11:30 local — an ordinary finished morning boat.
    startsAt: new Date("2026-08-04T11:30:00Z"),
    endsAt: new Date("2026-08-04T15:30:00Z"),
    booked,
    // Everybody who booked turned up, which is the ordinary day. A case about
    // a no-show says so by setting `sailed` lower (issue #1689).
    sailed: booked,
    capacity: 12,
    plannedDives: 2,
    crew: CREW_COUNTED_BACK,
    recapShoutout: null,
    ...overrides,
  };
}

/** One tap at the rail, as `latestTripStagesByTrip` hands it in. */
function stage(word: TripStage, recordedAt: Date): TripStageReading {
  return { stage: word, siteName: "Molasses Reef", recordedAt, recordedByName: "Marco Diaz" };
}

describe("assembleDayCloseout", () => {
  it("reads an all-clear day as exactly that: every boat home", () => {
    const state = assembleDayCloseout({
      trips: [trip({ tripId: "t1" }), trip({ tripId: "t2", title: "Sunset Dive" })],
      gaps: [],
      timeZone: TZ,
      now,
    });

    expect(state.shopDay).toBe("2026-08-04");
    expect(state.departures.map((d) => d.status)).toEqual(["all_home", "all_home"]);
  });

  it.each(["underway", "surface", "heading_in"] as const)(
    "keeps a fully counted late boat still out while staff report %s",
    (word) => {
      const state = assembleDayCloseout({
        trips: [trip({ tripId: "late", stage: stage(word, new Date("2026-08-04T14:00:00Z")) })],
        gaps: [],
        timeZone: TZ,
        now,
      });
      expect(state.departures[0]?.status).toBe("still_out");
      expect(assembleEveningClose(state.departures, now)).toMatchObject({
        allHome: false,
        closing: false,
      });
    },
  );

  it("keeps a day with zero departures calm — no boats is not an error", () => {
    const state = assembleDayCloseout({ trips: [], gaps: [], timeZone: TZ, now });

    expect(state.departures).toEqual([]);
  });

  it("makes an unreconciled after-dive count the loudest thing on the page", () => {
    const state = assembleDayCloseout({
      trips: [trip({ tripId: "t1" }), trip({ tripId: "t2", title: "Sunset Dive" })],
      gaps: [{ tripId: "t2", reason: "after_dive_uncounted", diveNumber: 2, uncounted: 3 }],
      timeZone: TZ,
      now,
    });

    // Loudest first: the gap outranks the clean boat whatever the sailing order.
    expect(state.departures[0]?.tripId).toBe("t2");
    expect(state.departures[0]?.status).toBe("unreconciled");
    expect(state.departures[0]?.uncounted).toBe(3);
    expect(state.departures[0]?.diveNumber).toBe(2);
  });

  it("headlines a missing diver over a clerical gap on the same boat", () => {
    const state = assembleDayCloseout({
      trips: [trip({ tripId: "t1" })],
      gaps: [
        { tripId: "t1", reason: "departure_uncounted", diveNumber: 0, uncounted: 2 },
        { tripId: "t1", reason: "missing_diver", diveNumber: 1, uncounted: 1 },
      ],
      timeZone: TZ,
      now,
    });

    expect(state.departures[0]?.gapReason).toBe("missing_diver");
    expect(state.departures[0]?.status).toBe("unreconciled");
  });

  it("tones a dock-count gap as paperwork rather than as a person in the water", () => {
    const state = assembleDayCloseout({
      trips: [trip({ tripId: "t1" })],
      gaps: [{ tripId: "t1", reason: "no_roll_call", diveNumber: 0, uncounted: 8 }],
      timeZone: TZ,
      now,
    });

    expect(state.departures[0]?.status).toBe("count_open");
  });

  it("says so while a boat is still out, and when one has not even left", () => {
    const state = assembleDayCloseout({
      trips: [
        trip({
          tripId: "out",
          title: "Afternoon Two-Tank",
          startsAt: new Date(now.getTime() - 3 * HOUR),
          endsAt: new Date(now.getTime() + 1 * HOUR),
        }),
        trip({
          tripId: "night",
          title: "Night Dive",
          startsAt: new Date(now.getTime() + 2 * HOUR),
          endsAt: new Date(now.getTime() + 5 * HOUR),
        }),
      ],
      gaps: [],
      timeZone: TZ,
      now,
    });

    expect(state.departures.map((d) => [d.tripId, d.status])).toEqual([
      ["out", "still_out"],
      ["night", "not_departed"],
    ]);
  });

  /**
   * The close-out's still-out window on the 25-hour day: a boat that left at
   * the first 01:30 and was due back at the second one has sailed but is not
   * back until an hour of real time after its due time, 02:30 EST.
   */
  it("measures a boat's hours out in real time across the repeated hour", () => {
    const leaves = new Date("2026-11-01T05:30:00Z"); // 01:30 EDT
    const due = new Date("2026-11-01T06:30:00Z"); // 01:30 EST
    const at = (iso: string) =>
      assembleDayCloseout({
        trips: [trip({ tripId: "owl", title: "Owl Dive", startsAt: leaves, endsAt: due })],
        gaps: [],
        timeZone: TZ,
        now: new Date(iso),
      }).departures[0]?.status;

    expect(at("2026-11-01T06:00:00Z")).toBe("not_departed"); // 01:00 EST
    expect(at("2026-11-01T07:00:00Z")).toBe("still_out"); // 02:00 EST
    expect(at("2026-11-01T07:30:00Z")).not.toBe("still_out"); // 02:30 EST
  });

  describe("a recorded home stage", () => {
    const MINUTE = 60 * 1000;
    /** Sailed at dawn, due back five minutes ago — still out for another 55. */
    const inBuffer = (overrides: Partial<CloseoutTripInput> = {}): CloseoutTripInput =>
      trip({
        tripId: "t1",
        startsAt: new Date(now.getTime() - 5 * HOUR),
        endsAt: new Date(now.getTime() - 5 * MINUTE),
        ...overrides,
      });
    const statusOf = (
      input: CloseoutTripInput,
      gaps: readonly CloseoutRollCallGap[] = [],
      at: Date = now,
    ) => assembleDayCloseout({ trips: [input], gaps, timeZone: TZ, now: at }).departures[0]?.status;

    it("settles a boat the clock would still call still out", () => {
      // The control first: without the tap this same departure is still out,
      // which is what makes the promotion below the stage's doing.
      expect(statusOf(inBuffer())).toBe("still_out");
      expect(
        statusOf(inBuffer({ stage: stage("home", new Date(now.getTime() - 10 * MINUTE)) })),
      ).toBe("all_home");
    });

    it("never closes the day over a diver nobody counted", () => {
      // **Constraint 1**, structurally: the gap branch returns before the
      // clock and the stage are consulted at all, so no tap at the rail can
      // promote a departure whose head count is open.
      const tapped = inBuffer({ stage: stage("home", new Date(now.getTime() - 10 * MINUTE)) });
      expect(
        statusOf(tapped, [{ tripId: "t1", reason: "missing_diver", diveNumber: 2, uncounted: 1 }]),
      ).toBe("unreconciled");
      expect(
        statusOf(tapped, [{ tripId: "t1", reason: "no_roll_call", diveNumber: 0, uncounted: 8 }]),
      ).toBe("count_open");
    });

    it("leaves a departure nobody tapped to the clock, exactly as before", () => {
      // **Constraint 2.** The buffer is unchanged for every shop that has
      // never tapped a stage: an hour past the scheduled return, and home.
      const elapsed = trip({
        tripId: "t1",
        startsAt: new Date(now.getTime() - 6 * HOUR),
        endsAt: new Date(now.getTime() - HOUR - MINUTE),
      });
      expect(statusOf(elapsed)).toBe("all_home");
      expect(statusOf({ ...elapsed, stage: null })).toBe("all_home");
    });

    it("keeps a late boat out until the staff word expires, then falls back to the clock", () => {
      const endsAt = new Date(now.getTime() - 3 * HOUR);
      const late = trip({
        tripId: "t1",
        startsAt: new Date(now.getTime() - 8 * HOUR),
        endsAt,
        stage: stage("underway", new Date(endsAt.getTime() - 5 * MINUTE)),
      });
      expect(statusOf(late)).toBe("still_out");
      expect(statusOf(late, [], new Date("2026-08-05T04:00:00Z"))).toBe("all_home");
    });

    it("does not finish a multi-day course on an earlier day's Home tap", () => {
      const course = trip({
        tripId: "course",
        endsAt: new Date("2026-08-06T21:00:00Z"),
        stage: stage("home", new Date("2026-08-04T21:00:00Z")),
      });
      expect(statusOf(course)).toBe("still_out");
      expect(statusOf(course, [], new Date("2026-08-05T21:30:00Z"))).toBe("still_out");
    });

    it("recognizes Home from a final meeting that crosses midnight", () => {
      const course = trip({
        tripId: "course",
        endsAt: new Date("2026-08-05T06:00:00Z"),
        stage: stage("home", new Date("2026-08-05T03:30:00Z")),
        meetingWindows: [
          { startsAt: new Date("2026-08-03T02:00:00Z"), endsAt: new Date("2026-08-03T06:00:00Z") },
          { startsAt: new Date("2026-08-05T02:00:00Z"), endsAt: new Date("2026-08-05T06:00:00Z") },
        ],
        startsAt: new Date("2026-08-03T02:00:00Z"),
      });
      expect(statusOf(course, [], new Date("2026-08-05T03:45:00Z"))).toBe("all_home");
    });

    it("promotes on home and on nothing else", () => {
      // **Constraint 4.** Four of the five words say the boat is out; only the
      // fifth says she is back, and only the fifth is allowed to say so.
      for (const word of ["boarding", "underway", "surface", "heading_in"] as const) {
        expect(
          statusOf(inBuffer({ stage: stage(word, new Date(now.getTime() - 10 * MINUTE)) })),
        ).toBe("still_out");
      }
    });

    it("keeps a live overdue boat out and still prioritizes a missing diver", () => {
      const overdue = trip({
        tripId: "t1",
        startsAt: new Date(now.getTime() - 6 * HOUR),
        endsAt: new Date(now.getTime() - HOUR - 30 * MINUTE),
        stage: stage("underway", new Date(now.getTime() - 10 * MINUTE)),
      });
      // The word is genuinely still speaking here, not quietly stale:
      expect(
        liveStageOf(
          overdue.stage ?? null,
          { startsAt: overdue.startsAt, endsAt: overdue.endsAt, timeZone: "UTC" },
          now,
        ),
      ).not.toBeNull();

      expect(statusOf(overdue)).toBe("still_out");
      expect(
        statusOf(overdue, [{ tripId: "t1", reason: "missing_diver", diveNumber: 2, uncounted: 1 }]),
      ).toBe("unreconciled");
    });

    it("leaves a boat the clock has not released alone, whatever the crew taps", () => {
      // `hasSailed` carries no matching promotion, and this pins that as a
      // decision rather than a bug: fifty minutes into an hour-buffered
      // departure every one of the five words reads `not_departed`, `home`
      // included. Nothing turns on it — `not_departed` and `still_out` are
      // both unsettled, and neither ends the day.
      for (const word of TRIP_STAGES) {
        expect(
          statusOf(
            trip({
              tripId: "t1",
              startsAt: new Date(now.getTime() - 50 * MINUTE),
              endsAt: new Date(now.getTime() + 3 * HOUR),
              stage: stage(word, new Date(now.getTime() - 45 * MINUTE)),
            }),
          ),
        ).toBe("not_departed");
      }
    });

    it("closes the day an hour early once the tap settles the last station", () => {
      // The unlock, end to end through the evening join: `settled` reads the
      // promoted status, so the closing block and the homecoming line both
      // arrive while the clock still has fifty-five minutes to run.
      const tapped = inBuffer({ stage: stage("home", new Date(now.getTime() - 10 * MINUTE)) });
      const untapped = inBuffer();

      expect(
        assembleEveningClose(
          assembleDayCloseout({ trips: [untapped], gaps: [], timeZone: TZ, now }).departures,
          now,
        ).closing,
      ).toBe(false);

      const evening = assembleEveningClose(
        assembleDayCloseout({ trips: [tapped], gaps: [], timeZone: TZ, now }).departures,
        now,
      );
      expect(evening.stations[0]?.settled).toBe(true);
      expect(evening.closing).toBe(true);
      expect(evening.allHome).toBe(true);
    });
  });

  it("marks only the boats that are actually back as ended, and carries each one's recap note", () => {
    // `ended` is what decides whether the close-out offers a departure the
    // crew's post-trip note. A boat still out has no day to write about yet
    // and one that has not left has no recap coming — the same reading
    // `sendDueRecaps` makes about whose recap is due.
    const state = assembleDayCloseout({
      trips: [
        trip({ tripId: "home", recapShoutout: "Eagle ray on the second dive!" }),
        trip({
          tripId: "out",
          title: "Afternoon Two-Tank",
          startsAt: new Date(now.getTime() - 3 * HOUR),
          endsAt: new Date(now.getTime() + 1 * HOUR),
        }),
        trip({
          tripId: "night",
          title: "Night Dive",
          startsAt: new Date(now.getTime() + 2 * HOUR),
          endsAt: new Date(now.getTime() + 5 * HOUR),
        }),
      ],
      gaps: [],
      timeZone: TZ,
      now,
    });

    const byTrip = new Map(state.departures.map((d) => [d.tripId, d]));
    expect(byTrip.get("home")?.ended).toBe(true);
    expect(byTrip.get("out")?.ended).toBe(false);
    expect(byTrip.get("night")?.ended).toBe(false);
    expect(byTrip.get("home")?.recapShoutout).toBe("Eagle ray on the second dive!");
    expect(byTrip.get("out")?.recapShoutout).toBeNull();
  });

  it("ignores another day's roll-call gaps: yesterday's residue is Today's chase, not tonight's list", () => {
    const state = assembleDayCloseout({
      trips: [trip({ tripId: "t1" })],
      gaps: [{ tripId: "yesterday", reason: "missing_diver", diveNumber: 1, uncounted: 1 }],
      timeZone: TZ,
      now,
    });

    expect(state.departures.map((d) => d.status)).toEqual(["all_home"]);
  });
});

/**
 * **The evening reading, and the one thing it must never get wrong** (ADR
 * 20260827-clearwater-surface-language, decision 4).
 *
 * The day closes when the day is over — with the standing one-hour
 * late-arrival buffer this app carries on every "has it sailed" question,
 * because trips run late. Everything else here is arithmetic over what
 * `assembleDayCloseout` already decided; this is the part a wrong answer would
 * put a shop's day to bed while a boat is still on the water.
 */
describe("assembleEveningClose", () => {
  const day = (overrides: Partial<CloseoutTripInput> & { tripId: string }) =>
    assembleDayCloseout({
      trips: [trip(overrides)],
      gaps: [],
      timeZone: TZ,
      now,
    }).departures;

  it("settles a boat whose head count closed clean, and counts everyone back", () => {
    const evening = assembleEveningClose(day({ tripId: "t1", booked: 10 }), now);

    expect(evening.stations.map((station) => [station.tripId, station.settled])).toEqual([
      ["t1", true],
    ]);
    // **Souls, not seats** (issue #1346): ten divers and the two crew who took
    // them out. The crew were in neither number until 2026-09-05, on the one
    // sentence in the product about who came home.
    expect([evening.divers, evening.crew]).toEqual([10, 2]);
    expect([evening.out, evening.back]).toEqual([12, 12]);
    expect(evening.closing).toBe(true);
    expect(evening.allHome).toBe(true);
  });

  /**
   * **A diver who never turned up did not go out, so nothing brings them
   * home** (issue #1689).
   *
   * Ten seats sold, one marked `no_show` at the desk, and the nine who sailed
   * all counted back. The sentence read "10 divers and 2 crew out, 12 back",
   * and because both numbers came off the one roster count they moved
   * together — so even `out === back` held and the moment was spent over a
   * boat whose own records say one of those twelve was never aboard.
   *
   * **The numbers are the assertion, never the flag.** Everybody who sailed is
   * home, so `allHome` stays correctly true; a case pinning it false would be
   * pinning the wrong fix.
   */
  it("leaves a diver marked no-show out of the souls that went out and came back", () => {
    const evening = assembleEveningClose(day({ tripId: "t1", booked: 10, sailed: 9 }), now);

    expect([evening.divers, evening.crew]).toEqual([9, 2]);
    expect([evening.out, evening.back]).toEqual([11, 11]);
    expect([evening.stations[0]?.sailed, evening.stations[0]?.back]).toEqual([9, 9]);
    expect(evening.allHome).toBe(true);
    // The roster the per-departure sentence names is still the ten sold.
    expect(evening.stations[0]?.booked).toBe(10);
  });

  it("withholds the moment when nobody counted the crew, and says so the way the manifest does", () => {
    // **The #1346 invariant, asserted on both surfaces at once.** A departure
    // whose divers are all counted back and whose two assigned crew have no
    // result at all: the home said "all boats are home" while the same boat's
    // manifest said `crew_awaiting`, because `listRollCallGaps` counts only
    // crew who already have a result. One fixture, both readings — asserting
    // `allHome` alone would let the two drift apart again.
    const crew: CrewRollCallSubject[] = [{}, {}];
    const evening = assembleEveningClose(day({ tripId: "t1", booked: 10, crew }), now);

    expect(evening.stations[0]?.status).toBe("all_home");
    expect(evening.closing).toBe(true);
    expect(evening.allHome).toBe(false);
    expect(
      rollCallCompleteness({
        checkpoint: "after_dive_2",
        totalDivers: 10,
        awaiting: 0,
        notBackAboard: 0,
        crew,
      }).crewReason,
    ).toBe("crew_awaiting");
  });

  it("withholds it from a departure that names no crew at all", () => {
    // `crew_none_assigned` parity with the manifest: an empty roster is a
    // scheduling gap, never evidence that nobody else was aboard.
    const evening = assembleEveningClose(day({ tripId: "t1", booked: 10, crew: [] }), now);

    expect(evening.stations[0]?.crewAccountedFor).toBe(false);
    expect(evening.allHome).toBe(false);
    // The divers still count, and the crew half is honestly zero.
    expect([evening.divers, evening.crew, evening.out]).toEqual([10, 0, 10]);
  });

  it("withholds it from a crew recorded entirely ashore, and counts none of them out", () => {
    // `crew_none_aboard`: a complete set of results that together say the boat
    // sailed with nobody running it.
    // `implied` is the carried-forward dock result: they never left, so they
    // are accounted for on land rather than missing from the water — and a
    // body that never left is not a soul the vessel sailed with, so neither
    // number carries them (issue #1689). The moment is withheld on the
    // verdict, not on the arithmetic, which is what the next case is about.
    const ashore: CrewRollCallSubject[] = [
      { rollCall: { state: "not_boarded", implied: true } },
      { rollCall: { state: "not_boarded", implied: true } },
    ];
    const evening = assembleEveningClose(day({ tripId: "t1", booked: 10, crew: ashore }), now);

    expect(evening.stations[0]?.crewAccountedFor).toBe(false);
    expect([evening.divers, evening.crew]).toEqual([10, 0]);
    expect([evening.out, evening.back]).toEqual([10, 10]);
    expect(evening.allHome).toBe(false);
  });

  /**
   * **A divemaster the crew marked ashore is not a soul the boat left with**
   * (issue #1689, review finding 2).
   *
   * The dock reality is a last-minute crew change: swap a DM at 07:00, the
   * crew mark the original ashore, and `changeTripCrew` refuses to unassign
   * anybody who has roll-call history — so they stay assigned forever and
   * stayed in the souls count. With one hand aboard and one ashore nothing
   * withheld the moment either: `crewIsAccountedFor` needs only one rostered
   * body aboard, so the evening said "10 divers and 2 crew out, 12 back" over
   * a boat that carried eleven people.
   */
  it("counts only the crew who boarded, on a trip that left one of them on the dock", () => {
    const swapped: CrewRollCallSubject[] = [
      { rollCall: { state: "boarded" } },
      { rollCall: { state: "not_boarded", implied: true } },
    ];
    const evening = assembleEveningClose(day({ tripId: "t1", booked: 10, crew: swapped }), now);

    expect([evening.divers, evening.crew]).toEqual([10, 1]);
    expect([evening.out, evening.back]).toEqual([11, 11]);
    expect([evening.stations[0]?.crewSailed, evening.stations[0]?.crewBack]).toEqual([1, 1]);
    // The records are complete and everybody rostered is accounted for — one
    // aboard and home, one ashore — so the moment is correctly granted. The
    // fix is the number, not the flag.
    expect(evening.stations[0]?.crewAccountedFor).toBe(true);
    expect(evening.allHome).toBe(true);
  });

  it("counts a crew member who did not come back as still out", () => {
    const crew: CrewRollCallSubject[] = [
      { rollCall: { state: "boarded" } },
      { rollCall: { state: "not_boarded" } },
    ];
    const evening = assembleEveningClose(day({ tripId: "t1", booked: 10, crew }), now);

    expect([evening.out, evening.back]).toEqual([12, 11]);
    expect(evening.allHome).toBe(false);
  });

  it("holds the closing block back while a boat is still out", () => {
    // **The pin.** A departure due back in an hour is not a departure the day
    // may be closed over, and nothing on the page may suggest otherwise.
    const departures = assembleDayCloseout({
      trips: [
        trip({ tripId: "home" }),
        trip({
          tripId: "out",
          startsAt: new Date(now.getTime() - 3 * HOUR),
          endsAt: new Date(now.getTime() + HOUR),
        }),
      ],
      gaps: [],
      timeZone: TZ,
      now,
    }).departures;
    const evening = assembleEveningClose(departures, now);

    expect(evening.stations.find((station) => station.tripId === "out")?.settled).toBe(false);
    expect(evening.closing).toBe(false);
    expect(evening.allHome).toBe(false);
  });

  it("holds it back through the whole late-arrival buffer, and lets go the moment it passes", () => {
    // A boat scheduled home ten minutes ago has not settled: trips run late,
    // and the hour is the allowance every other "is it back" question makes.
    const justIn = trip({
      tripId: "late",
      startsAt: new Date(now.getTime() - 4 * HOUR),
      endsAt: new Date(now.getTime() - 10 * 60 * 1000),
    });
    const before = assembleEveningClose(
      assembleDayCloseout({ trips: [justIn], gaps: [], timeZone: TZ, now }).departures,
      now,
    );
    expect(before.closing).toBe(false);

    const later = new Date(now.getTime() + 51 * 60 * 1000);
    const after = assembleEveningClose(
      assembleDayCloseout({
        trips: [justIn],
        gaps: [],
        timeZone: TZ,
        now: later,
      }).departures,
      later,
    );
    expect(after.closing).toBe(true);
  });

  it("never closes a day that had no departures at all", () => {
    const evening = assembleEveningClose([], now);

    expect(evening.stations).toEqual([]);
    expect(evening.closing).toBe(false);
    // Nothing sailed, so there is no homecoming to mark — the quiet-day
    // collapse is the page, not a celebration about an empty dock.
    expect(evening.allHome).toBe(false);
  });

  it("subtracts an after-dive gap from the count back, and withholds the moment", () => {
    const departures = assembleDayCloseout({
      trips: [trip({ tripId: "t1", booked: 10 })],
      gaps: [{ tripId: "t1", reason: "missing_diver", diveNumber: 2, uncounted: 1 }],
      timeZone: TZ,
      now,
    }).departures;
    const evening = assembleEveningClose(departures, now);

    expect([evening.out, evening.back]).toEqual([12, 11]);
    // The day is over, so the block may render — but a boat that came back one
    // person short is not "all boats are home", and the accent stays unspent.
    expect(evening.closing).toBe(true);
    expect(evening.allHome).toBe(false);
  });

  it("leaves a dock-count gap's numbers alone — paperwork is not a person in the water", () => {
    const departures = assembleDayCloseout({
      trips: [trip({ tripId: "t1", booked: 10 })],
      gaps: [{ tripId: "t1", reason: "no_roll_call", diveNumber: 0, uncounted: 10 }],
      timeZone: TZ,
      now,
    }).departures;
    const evening = assembleEveningClose(departures, now);

    expect([evening.out, evening.back]).toEqual([12, 12]);
    // …and precisely because the arithmetic comes out even, the moment must
    // not: nobody counted this boat at the dock, so "10 out, 10 back" is a
    // claim the shop's records cannot support.
    expect(evening.stations[0]?.status).toBe("count_open");
    expect(evening.closing).toBe(true);
    expect(evening.allHome).toBe(false);
  });

  it("puts the stations in clock order, not in the loudest-first order the list arrives in", () => {
    const departures = assembleDayCloseout({
      trips: [
        trip({ tripId: "dawn", startsAt: new Date("2026-08-04T11:00:00Z") }),
        trip({
          tripId: "afternoon",
          startsAt: new Date("2026-08-04T15:00:00Z"),
          endsAt: new Date("2026-08-04T18:00:00Z"),
        }),
      ],
      gaps: [{ tripId: "afternoon", reason: "no_roll_call", diveNumber: 0, uncounted: 2 }],
      timeZone: TZ,
      now,
    }).departures;
    // The closing list ranks the loudest departure first; the spine is a clock.
    expect(departures[0]?.tripId).toBe("afternoon");
    expect(assembleEveningClose(departures, now).stations.map((s) => s.tripId)).toEqual([
      "dawn",
      "afternoon",
    ]);
  });

  it("reads two boats at the same minute by title, whatever ids the seed minted", () => {
    const at = new Date("2026-08-04T11:30:00Z");
    for (const ids of [
      ["a-id", "z-id"],
      ["z-id", "a-id"],
    ]) {
      const departures = assembleDayCloseout({
        trips: [
          trip({ tripId: ids[0], title: "Two-Tank Reef", startsAt: at }),
          trip({ tripId: ids[1], title: "Morning Two-Tank", startsAt: at }),
        ],
        gaps: [],
        timeZone: TZ,
        now,
      }).departures;
      expect(assembleEveningClose(departures, now).stations.map((s) => s.title)).toEqual([
        "Morning Two-Tank",
        "Two-Tank Reef",
      ]);
    }
  });
});

/**
 * The glossary said every departure's end state is read off the same roll-call
 * evidence Today chases. Since issue #1480 it is read off that evidence, then
 * the clock, then the crew's own stage — and the stage only ever promotes
 * (`dive-domain-expert`, the RFH-07 layer). A reader who takes the old sentence
 * at its word cannot tell why a departure the clock calls still-out reads home.
 *
 * A text scan, like `src/lib/gear/gear.test.ts`'s register-group entry.
 */
describe("the glossary's close-out entry", () => {
  const entry = async () => {
    const glossary = await readFile(
      path.join(process.cwd(), "docs/product/glossary/operations.md"),
      "utf8",
    );
    const block = glossary.split(/^- \*\*/m).find((part) => part.startsWith("Close-out**"));
    expect(block, "docs/product/glossary/operations.md has no **Close-out** entry").toBeDefined();
    return block ?? "";
  };

  it("states the three sources in the order departureStatus reads them", async () => {
    const text = await entry();
    expect(text).toContain("departureStatus");
    const [roll, stage, clock] = [
      "roll-call evidence",
      "staff boat reading",
      "clock as fallback",
    ].map((needle) => text.indexOf(needle));
    expect(roll).toBeGreaterThan(-1);
    expect(stage).toBeGreaterThan(roll);
    expect(clock).toBeGreaterThan(stage);
  });

  it("distinguishes a closed count from return to the dock", async () => {
    const text = await entry();
    expect(text).toContain("issue #1480");
    expect(text).toContain("A complete final roll call means everyone is back aboard");
    expect(text).toContain("A speaking non-home stage keeps the station `still_out`");
  });
});

describe("dayTakings", () => {
  // The whole of `MonthlyReport` is not the shape under test; these are the
  // three fields the evening reads, and the type pins that for us.
  const report = (
    over: Partial<{
      revenueCents: number;
      tipsCents: number;
      importedFinancialRecordCount: number;
    }> = {},
  ) => ({
    revenueCents: 0,
    tipsCents: 0,
    importedFinancialRecordCount: 0,
    ...over,
  });

  it("says nothing about a day that took nothing", () => {
    // The common answer, and the one that keeps a cash shop from meeting a
    // line reading zero every night of its working life.
    expect(dayTakings(report())).toBeNull();
  });

  it("reads a day that took money", () => {
    expect(dayTakings(report({ revenueCents: 124_000 }))).toEqual({
      revenueCents: 124_000,
      tipsCents: 0,
      importedRecordCount: 0,
      boatTips: [],
    });
  });

  it("carries the tips by boat, and none on a day that took no tips", () => {
    const boat = {
      tripId: "t1",
      startsAt: new Date("2026-10-09T13:00:00Z"),
      label: "Manta",
      cents: 8_000,
    };
    expect(dayTakings(report({ revenueCents: 1_000, tipsCents: 8_000 }), [boat])?.boatTips).toEqual(
      [boat],
    );
    expect(dayTakings(report({ revenueCents: 1_000 }), [boat])?.boatTips).toEqual([]);
  });

  it("keeps tips beside revenue rather than inside it", () => {
    // The rule the month already obeys (`MonthlyReportInput.tipsCents`): a tip
    // is its own Stripe charge, 100% the shop's, outside the booking payment
    // gate. Summing them here would make tonight's figure disagree with the
    // same day read inside `/reports`, and nothing would go red.
    const reading = dayTakings(report({ revenueCents: 124_000, tipsCents: 8_500 }));
    expect(reading?.revenueCents).toBe(124_000);
    expect(reading?.tipsCents).toBe(8_500);
  });

  it("reads a day whose only money is a tip", () => {
    // A shop whose seats were all paid before today can still be tipped on
    // today's boat, and that is money the day made.
    expect(dayTakings(report({ tipsCents: 2_000 }))?.tipsCents).toBe(2_000);
  });

  it("reads a day that went backwards", () => {
    // Imported refunds can outrun imported payments, and `revenueCents` is
    // signed. A negative day is a real fact the evening states rather than
    // rounds away to silence — the fork is "no money at all", not "no profit".
    expect(dayTakings(report({ revenueCents: -4_500 }))?.revenueCents).toBe(-4_500);
  });

  it("carries the unverified imported count through to the reading", () => {
    // Money inside the figure that Stripe never confirmed. The month's revenue
    // card names it; the evening has to be able to name it too.
    expect(
      dayTakings(report({ revenueCents: 30_000, importedFinancialRecordCount: 4 }))
        ?.importedRecordCount,
    ).toBe(4);
  });
});

/**
 * **Tomorrow from tonight speaks once today's boats are due back** (fifth-loop
 * ideas, item 2; dive-domain review FIX 3): past the day's last scheduled
 * return, or on a day with no boats at all. The takings keep the stricter
 * rule, every boat settled.
 */
