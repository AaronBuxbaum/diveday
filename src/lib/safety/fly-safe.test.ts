import { describe, expect, it } from "vitest";
import { HOUR_MS } from "@/lib/time/clock";
import { formatWeekdayTime } from "@/lib/time/format";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import {
  DEFAULT_FLY_SAFE_HOURS,
  type FlySafeInput,
  flySafeFrom,
  flySafeMessageKey,
  plannedFlySafeFrom,
  plannedFlySafeMessageKey,
} from "./fly-safe";

const endsAt = new Date("2026-07-25T22:00:00.000Z");
/**
 * The instant the rest of the product calls the boat home, and the only
 * scheduled-return anchor this module may use: boats run late, `hasReturned`
 * is what says one is back, and it allows the departure buffer first.
 */
const scheduledHome = new Date(endsAt.getTime() + DEPARTURE_BUFFER_MS);
const home = new Date(endsAt.getTime() + 2 * HOUR_MS);
const hours = DEFAULT_FLY_SAFE_HOURS;

describe("flySafeFrom", () => {
  it("anchors on the last recorded exit and takes the single-dive hours for a one-tank day", () => {
    const exit = new Date("2026-07-25T20:10:00.000Z");
    const result = flySafeFrom({
      executedDives: [{ diveNumber: 1, exitedAt: exit }],
      plannedDives: 1,
      endsAt,
      divedRecently: false,
      now: home,
      hours,
    });
    expect(result).toEqual({
      from: new Date(exit.getTime() + 18 * HOUR_MS),
      basis: "single",
      reason: "one_dive",
      anchor: "last_dive",
      hours: 18,
    });
  });

  it("takes the repetitive hours once the day held more than one dive, from the later exit", () => {
    const first = new Date("2026-07-25T19:00:00.000Z");
    const second = new Date("2026-07-25T21:15:00.000Z");
    const result = flySafeFrom({
      executedDives: [
        { diveNumber: 2, exitedAt: second },
        { diveNumber: 1, exitedAt: first },
      ],
      plannedDives: 2,
      endsAt,
      divedRecently: false,
      now: home,
      hours,
    });
    expect(result).toMatchObject({ basis: "repetitive", anchor: "last_dive", hours: 24 });
    expect(result?.from).toEqual(new Date(second.getTime() + 24 * HOUR_MS));
  });

  it("reads today's single tank as repetitive for a diver who already dived here yesterday", () => {
    // The case that matters. DAN's 18 hours covers "repetitive dives
    // *or* multiple days of diving", and this is the second half: one tank
    // today, but not this diver's first day in the water.
    const exit = new Date("2026-07-25T20:10:00.000Z");
    const result = flySafeFrom({
      executedDives: [{ diveNumber: 1, exitedAt: exit }],
      plannedDives: 1,
      endsAt,
      divedRecently: true,
      now: home,
      hours,
    });
    expect(result).toEqual({
      from: new Date(exit.getTime() + 24 * HOUR_MS),
      basis: "repetitive",
      reason: "earlier_day",
      anchor: "last_dive",
      hours: 24,
    });
  });

  it("leaves a first day of diving alone", () => {
    // The inverse of the case above, and the only one that can catch the flag
    // being read backwards — a `!divedRecently` would pass that test and fail
    // this one.
    const exit = new Date("2026-07-25T20:10:00.000Z");
    expect(
      flySafeFrom({
        executedDives: [{ diveNumber: 1, exitedAt: exit }],
        plannedDives: 1,
        endsAt,
        divedRecently: false,
        now: home,
        hours,
      }),
    ).toMatchObject({ basis: "single", hours: 18 });
  });

  it("names which of the three routes reached repetitive, recorded count first", () => {
    // The diver's sentence branches on this, so it is not a label: a day the
    // crew logged as two tanks must say so rather than be explained by
    // yesterday, which is why the recorded count is read before the flag.
    const exit = new Date("2026-07-25T20:10:00.000Z");
    const one = { diveNumber: 1, exitedAt: exit };
    const two = { diveNumber: 2, exitedAt: exit };
    const reasonOf = (
      executedDives: (typeof one)[],
      plannedDives: number,
      divedRecently: boolean,
    ) =>
      flySafeFrom({ executedDives, plannedDives, endsAt, divedRecently, now: home, hours })?.reason;
    expect(reasonOf([one], 1, false)).toBe("one_dive");
    expect(reasonOf([one, two], 2, false)).toBe("dives_recorded");
    expect(reasonOf([one], 2, false)).toBe("dives_planned");
    expect(reasonOf([one], 1, true)).toBe("earlier_day");
    // A two-tank day is explained by its own record, not by yesterday.
    expect(reasonOf([one, two], 2, true)).toBe("dives_recorded");
  });

  it("is one more route to repetitive, never a different answer", () => {
    // A two-tank day by a diver who also dived yesterday is repetitive once,
    // not twice: the flag may widen who reaches this basis and may never move
    // the hours it carries.
    const first = new Date("2026-07-25T19:00:00.000Z");
    const second = new Date("2026-07-25T21:15:00.000Z");
    const dives = [
      { diveNumber: 1, exitedAt: first },
      { diveNumber: 2, exitedAt: second },
    ];
    expect(
      flySafeFrom({
        executedDives: dives,
        plannedDives: 2,
        endsAt,
        divedRecently: true,
        now: home,
        hours,
      }),
    ).toEqual(
      flySafeFrom({
        executedDives: dives,
        plannedDives: 2,
        endsAt,
        divedRecently: false,
        now: home,
        hours,
      }),
    );
  });

  it("reads a two-dive plan as repetitive even when the crew logged only one tank", () => {
    // Asserted whole, anchor and instant included. It used to assert the basis
    // and the hours alone, which left the one thing that was wrong unpinned:
    // the day's record is short of its plan, so tank one's exit is the last
    // *recorded* one rather than the last one, and the clock started there. On
    // a two-tank morning charter that is about two and a half hours early.
    const exit = new Date("2026-07-25T20:10:00.000Z");
    const result = flySafeFrom({
      executedDives: [{ diveNumber: 1, exitedAt: exit }],
      plannedDives: 2,
      endsAt,
      divedRecently: false,
      now: home,
      hours,
    });
    expect(result).toEqual({
      from: new Date(scheduledHome.getTime() + 24 * HOUR_MS),
      basis: "repetitive",
      reason: "dives_planned",
      anchor: "scheduled_return",
      hours: 24,
    });
    expect(result?.from.getTime()).toBeGreaterThan(exit.getTime() + 24 * HOUR_MS);
  });

  it("says nothing, rather than tank one's answer, while a short record's boat is still out", () => {
    // The same treatment the untimed later dive gets: an unlogged tank is a
    // hole in the record, and until the boat is home there is no instant on it
    // that is not before the day's real last dive ended.
    const exit = new Date("2026-07-25T20:10:00.000Z");
    expect(
      flySafeFrom({
        executedDives: [{ diveNumber: 1, exitedAt: exit }],
        plannedDives: 2,
        endsAt,
        divedRecently: false,
        now: endsAt,
        hours,
      }),
    ).toBeNull();
  });

  it("keeps the logged exit when a short record's one tank ran past the buffered return", () => {
    // The return is a floor under the anchor, never a ceiling over it: a boat
    // that came in late must not shorten the wait. The exit is two hours past
    // the scheduled return so it is past the buffered one too — at one hour it
    // would merely tie with it and prove nothing.
    const lateExit = new Date(endsAt.getTime() + 2 * HOUR_MS);
    const result = flySafeFrom({
      executedDives: [{ diveNumber: 1, exitedAt: lateExit }],
      plannedDives: 2,
      endsAt,
      divedRecently: false,
      now: new Date(lateExit.getTime() + 3 * HOUR_MS),
      hours,
    });
    expect(result).toEqual({
      from: new Date(lateExit.getTime() + 24 * HOUR_MS),
      basis: "repetitive",
      reason: "dives_planned",
      anchor: "scheduled_return",
      hours: 24,
    });
  });

  it("anchors on the last exit once the crew logged every tank the departure planned", () => {
    // The other side of the line: a whole record is the crew's own answer and
    // the scheduled return never overrides it, late boat or early one.
    const first = new Date("2026-07-25T19:00:00.000Z");
    const second = new Date("2026-07-25T21:15:00.000Z");
    expect(
      flySafeFrom({
        executedDives: [
          { diveNumber: 1, exitedAt: first },
          { diveNumber: 2, exitedAt: second },
        ],
        plannedDives: 2,
        endsAt,
        divedRecently: false,
        now: home,
        hours,
      }),
    ).toEqual({
      from: new Date(second.getTime() + 24 * HOUR_MS),
      basis: "repetitive",
      reason: "dives_recorded",
      anchor: "last_dive",
      hours: 24,
    });
  });

  it("falls back to the scheduled return once the boat is home, when nothing was recorded", () => {
    const result = flySafeFrom({
      executedDives: [],
      plannedDives: 2,
      endsAt,
      divedRecently: false,
      now: home,
      hours,
    });
    expect(result).toEqual({
      from: new Date(scheduledHome.getTime() + 24 * HOUR_MS),
      basis: "repetitive",
      reason: "dives_planned",
      anchor: "scheduled_return",
      hours: 24,
    });
  });

  it("carries the departure buffer into the scheduled-return anchor", () => {
    // The hole this pins: the branch gated on `hasReturned` — scheduled return
    // plus the buffer, because boats run late — and then anchored on the bare
    // scheduled time, computing as if the same boat tied up punctually. A day
    // due back at 22:00Z that comes in at 23:30Z read an hour early, in a
    // sentence that ends by citing DAN.
    const result = flySafeFrom({
      executedDives: [],
      plannedDives: 2,
      endsAt,
      divedRecently: false,
      now: home,
      hours,
    });
    expect(result?.from).toEqual(new Date(endsAt.getTime() + DEPARTURE_BUFFER_MS + 24 * HOUR_MS));
    expect(result?.from.getTime()).toBeGreaterThan(endsAt.getTime() + 24 * HOUR_MS);
    // And it is exactly the buffer, not an hour this module spells for itself:
    // the earliest `now` that gets an answer at all is the anchor.
    const earliestAnswer = flySafeFrom({
      executedDives: [],
      plannedDives: 2,
      endsAt,
      divedRecently: false,
      now: scheduledHome,
      hours,
    });
    expect(earliestAnswer?.from).toEqual(new Date(scheduledHome.getTime() + 24 * HOUR_MS));
  });

  it("says nothing while the boat is still out by the one-hour buffer", () => {
    const justPastReturn = new Date(endsAt.getTime() + 30 * 60 * 1000);
    expect(
      flySafeFrom({
        executedDives: [],
        plannedDives: 2,
        endsAt,
        divedRecently: false,
        now: justPastReturn,
        hours,
      }),
    ).toBeNull();
    expect(
      flySafeFrom({
        executedDives: [],
        plannedDives: 2,
        endsAt: null,
        divedRecently: false,
        now: home,
        hours,
      }),
    ).toBeNull();
  });

  it("never anchors on an earlier dive when a later one was recorded without its exit", () => {
    const firstExit = new Date("2026-07-25T19:00:00.000Z");
    const dives = [
      { diveNumber: 1, exitedAt: firstExit },
      { diveNumber: 2, exitedAt: null },
    ];
    // Boat home: the return is the later of the two instants, so it anchors.
    expect(
      flySafeFrom({
        executedDives: dives,
        plannedDives: 2,
        endsAt,
        divedRecently: false,
        now: home,
        hours,
      }),
    ).toEqual({
      from: new Date(scheduledHome.getTime() + 24 * HOUR_MS),
      basis: "repetitive",
      reason: "dives_recorded",
      anchor: "scheduled_return",
      hours: 24,
    });
    // Boat not yet home: no honest answer at all, rather than dive one's.
    expect(
      flySafeFrom({
        executedDives: dives,
        plannedDives: 2,
        endsAt,
        divedRecently: false,
        now: endsAt,
        hours,
      }),
    ).toBeNull();
  });

  it("keeps a recorded exit that runs past the buffered return when the record is incomplete", () => {
    const lateExit = new Date(endsAt.getTime() + 2 * HOUR_MS);
    const result = flySafeFrom({
      executedDives: [
        { diveNumber: 1, exitedAt: lateExit },
        { diveNumber: 2, exitedAt: null },
      ],
      plannedDives: 2,
      endsAt,
      divedRecently: false,
      now: new Date(lateExit.getTime() + 3 * HOUR_MS),
      hours,
    });
    expect(result?.from).toEqual(new Date(lateExit.getTime() + 24 * HOUR_MS));
  });

  it("renders in the shop's zone through the shared formatter", () => {
    const exit = new Date("2026-07-25T20:10:00.000Z");
    const result = flySafeFrom({
      executedDives: [{ diveNumber: 1, exitedAt: exit }],
      plannedDives: 1,
      endsAt,
      divedRecently: false,
      now: home,
      hours,
    });
    if (!result) throw new Error("expected a result");
    // 20:10Z + 18h = 14:10Z on the 26th, a Sunday, which is 10:10 AM in Key Largo.
    // One unit on the line (src/lib/time/date-parts.ts): U+00A0 where Intl had a space.
    expect(formatWeekdayTime(result.from, "en-US", "America/New_York")).toBe(
      "Sunday\u00A010:10\u00A0AM",
    );
    expect(formatWeekdayTime(result.from, "es-ES", "America/New_York")).toBe("domingo, 10:10");
    expect(formatWeekdayTime(result.from, "en-US", "UTC")).toBe("Sunday\u00A02:10\u00A0PM");
  });
});

describe("DEFAULT_FLY_SAFE_HOURS", () => {
  it("is the fixed rule: 18 hours after one dive, 24 after more", () => {
    expect(DEFAULT_FLY_SAFE_HOURS).toEqual({ single: 18, repetitive: 24 });
  });

  it("sits at or above DAN's published minimums so the attribution stays true", () => {
    expect(DEFAULT_FLY_SAFE_HOURS.single).toBeGreaterThanOrEqual(12);
    expect(DEFAULT_FLY_SAFE_HOURS.repetitive).toBeGreaterThanOrEqual(18);
  });

  it("never lets the repetitive reading shorten a wait", () => {
    expect(DEFAULT_FLY_SAFE_HOURS.repetitive).toBeGreaterThanOrEqual(DEFAULT_FLY_SAFE_HOURS.single);
  });
});

describe("flySafeMessageKey", () => {
  /**
   * The two routes a diver cannot check state their reason, and the two they
   * can do not. Neither surface that renders this sentence shows the day's
   * dive count — the recap card has no "{n} dives logged", which would count
   * the trip row rather than the diver, and the recap email
   * is a greeting, the sites, this sentence and a link — so "it is a few lines
   * above" was never an answer for either of them.
   */
  it("explains itself on the routes the diver cannot read off the day", () => {
    expect(flySafeMessageKey({ anchor: "last_dive", reason: "one_dive" })).toBe("flySafeAfterDive");
    expect(flySafeMessageKey({ anchor: "scheduled_return", reason: "one_dive" })).toBe(
      "flySafeAfterReturn",
    );
    // They were in the water for these: the day they remember is the reason.
    expect(flySafeMessageKey({ anchor: "last_dive", reason: "dives_recorded" })).toBe(
      "flySafeAfterDive",
    );
    expect(flySafeMessageKey({ anchor: "scheduled_return", reason: "dives_recorded" })).toBe(
      "flySafeAfterReturn",
    );
    expect(flySafeMessageKey({ anchor: "last_dive", reason: "earlier_day" })).toBe(
      "flySafeAfterDiveEarlierDay",
    );
    expect(flySafeMessageKey({ anchor: "scheduled_return", reason: "earlier_day" })).toBe(
      "flySafeAfterReturnEarlierDay",
    );
    // The figure comes from the plan, so it can be more than the diver dived:
    // unexplained, a one-tank diver reads the two-tank number as a bug, and a
    // number a diver takes for a bug is one they ignore.
    expect(flySafeMessageKey({ anchor: "scheduled_return", reason: "dives_planned" })).toBe(
      "flySafeAfterReturnDivesPlanned",
    );
  });

  it("has one planned-dives sentence because that route has one anchor", () => {
    // The route needs a record short of its plan, which is the same condition
    // that sends the anchor to the buffered return — so a second key would be
    // copy nobody can reach. The day that stops being true, the sentence drops
    // its reason in silence, which is why both halves are pinned here.
    const exit = new Date("2026-07-25T20:10:00.000Z");
    const shortRecords: FlySafeInput["executedDives"][] = [[], [{ diveNumber: 1, exitedAt: exit }]];
    for (const executedDives of shortRecords) {
      const result = flySafeFrom({
        executedDives,
        plannedDives: 2,
        endsAt,
        divedRecently: false,
        now: home,
        hours,
      });
      expect(result).toMatchObject({ reason: "dives_planned", anchor: "scheduled_return" });
      expect(result && flySafeMessageKey(result)).toBe("flySafeAfterReturnDivesPlanned");
    }
  });
});

/**
 * **A departure that went past no-decompression limits gets no number**
 * (H-20260916-may-diveday-assert-about). DAN's preflight guidance covers no-decompression diving
 * and
 * declines to give a figure for a dive that took stops, so the recap says
 * nothing about flying rather than quoting the recreational interval beside
 * DAN's name. Every other route to an answer is overruled by it.
 */
describe("flySafeFrom — a departure past no-decompression limits (H-20260916-may-diveday-assert-about)", () => {
  const exit = new Date("2026-07-25T20:10:00.000Z");
  const base: FlySafeInput = {
    executedDives: [{ diveNumber: 1, exitedAt: exit }],
    plannedDives: 1,
    endsAt,
    divedRecently: false,
    now: home,
    hours,
  };

  it("answers nothing for a flagged departure, whatever the record holds", () => {
    expect(flySafeFrom({ ...base, exceedsNoDecoLimits: true })).toBeNull();
    expect(
      flySafeFrom({
        ...base,
        executedDives: [],
        plannedDives: 2,
        divedRecently: true,
        exceedsNoDecoLimits: true,
      }),
    ).toBeNull();
  });

  it("answers nothing after an earlier flagged departure in the window, though this one is not", () => {
    expect(flySafeFrom({ ...base, decompressionRecently: true })).toBeNull();
    expect(flySafeFrom({ ...base, decompressionRecently: false })).toEqual(flySafeFrom(base));
  });

  it("answers as before for a departure that is not flagged, or says nothing about it", () => {
    expect(flySafeFrom({ ...base, exceedsNoDecoLimits: false })).toEqual(flySafeFrom(base));
    expect(flySafeFrom(base)).not.toBeNull();
  });
});

/**
 * **The planned form**. Read before the boat
 * sails, so every case leans toward the longer wait the recap could still say.
 */
describe("plannedFlySafeFrom", () => {
  const plan = {
    plannedDives: 1,
    endsAt,
    divedRecently: false,
    nextDiveStartsAt: null,
    hours,
  };

  it("anchors on the buffered return, the latest instant an on-time recap could use", () => {
    expect(plannedFlySafeFrom(plan)).toEqual({
      from: new Date(scheduledHome.getTime() + 18 * HOUR_MS),
      reason: "one_dive",
      hours: 18,
    });
  });

  it("names a margin the copy can say: the buffer is exactly one hour", () => {
    // The sentence reads "plus an hour in case we run late".
    expect(DEPARTURE_BUFFER_MS).toBe(HOUR_MS);
  });

  it("is never earlier than the recap's answer for the same day, when the boat is on time", () => {
    const planned = plannedFlySafeFrom({ ...plan, plannedDives: 2 });
    const recorded = flySafeFrom({
      executedDives: [],
      plannedDives: 2,
      endsAt,
      divedRecently: false,
      now: home,
      hours,
    });
    expect(planned?.from.getTime()).toBeGreaterThanOrEqual(recorded?.from.getTime() ?? 0);
  });

  it("takes the repetitive hours for a two-tank plan, or a dive day in the window", () => {
    expect(plannedFlySafeFrom({ ...plan, plannedDives: 2 })).toMatchObject({
      reason: "dives_planned",
      hours: 24,
    });
    expect(plannedFlySafeFrom({ ...plan, divedRecently: true })).toMatchObject({
      reason: "earlier_day",
      hours: 24,
    });
  });

  it("says nothing past no-decompression limits, here or earlier in the window (H-20260916-may-diveday-assert-about)", () => {
    expect(plannedFlySafeFrom({ ...plan, exceedsNoDecoLimits: true })).toBeNull();
    expect(plannedFlySafeFrom({ ...plan, decompressionRecently: true })).toBeNull();
  });

  it("says nothing for a departure with no scheduled end", () => {
    expect(plannedFlySafeFrom({ ...plan, endsAt: null })).toBeNull();
  });

  it("yields to a later dive with the shop inside the wait, whose own page says the time", () => {
    const from = new Date(scheduledHome.getTime() + 18 * HOUR_MS);
    expect(
      plannedFlySafeFrom({ ...plan, nextDiveStartsAt: new Date(from.getTime() - 1) }),
    ).toBeNull();
    expect(plannedFlySafeFrom({ ...plan, nextDiveStartsAt: from })?.from).toEqual(from);
  });

  it("never says the single-dive wait when the diver's earlier days are unknown", () => {
    const unknown = { ...plan, divedRecently: "unknown" } as const;
    expect(plannedFlySafeFrom(unknown)).toBeNull();
    expect(plannedFlySafeFrom({ ...unknown, plannedDives: 2 })).toMatchObject({
      reason: "dives_planned",
      hours: 24,
    });
  });

  it("picks the sentence whose reason clause matches", () => {
    expect(plannedFlySafeMessageKey("one_dive")).toBe("flySafePlanned");
    expect(plannedFlySafeMessageKey("dives_planned")).toBe("flySafePlannedDivesPlanned");
    expect(plannedFlySafeMessageKey("earlier_day")).toBe("flySafePlannedEarlierDay");
  });
});
