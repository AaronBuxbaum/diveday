import { describe, expect, it } from "vitest";
import { primaryBlocker } from "@/lib/boarding/blockers";
import type { ReadinessBlocker } from "@/lib/boarding/readiness";
import { KIND_AUDIENCE } from "@/lib/day/today-kinds";
import { ACTION_KIND_META } from "./action-kind-meta";
import { assembleDaySpine, sortStationRows, spineIsQuiet, spineJobCount } from "./day-spine";
import { filterActionsForRoles, roleLensFor, rollCallGapUrgency, type TodayAction } from "./today";
import { boat, departure, hoursFromNow } from "./today.test-support";

function blocker(code: ReadinessBlocker["code"]): ReadinessBlocker {
  return { code };
}

function action(overrides: Partial<TodayAction> = {}): TodayAction {
  return {
    id: "a",
    kind: "waiver",
    urgency: "now",
    subject: "Diver",
    context: null,
    detail: "…",
    actionLabel: "Do it",
    href: "/",
    dueAt: hoursFromNow(2),
    ...overrides,
  };
}

describe("primaryBlocker", () => {
  it("returns null when a diver is clear", () => {
    expect(primaryBlocker([])).toBeNull();
  });

  it("ranks evidence that has to come from a physician above dock-side work", () => {
    const chosen = primaryBlocker([blocker("payment_due"), blocker("medical_review")]);
    expect(chosen?.code).toBe("medical_review");
  });

  it("ranks a missing card above an unsent waiver", () => {
    const chosen = primaryBlocker([blocker("waiver_not_sent"), blocker("certification_missing")]);
    expect(chosen?.code).toBe("certification_missing");
  });

  it("keeps the first blocker when severity ties", () => {
    const chosen = primaryBlocker([blocker("waiver_pending"), blocker("waiver_lapsed")]);
    expect(chosen?.code).toBe("waiver_pending");
  });
});

describe("Needs you ordering of the roll call (sortStationRows)", () => {
  it("puts an unfinished roll call ahead of a medical review on the same boat", () => {
    // Both are danger and share a `dueAt`, so severity breaks the tie, and
    // nothing outranks the count that says whether everyone came back.
    const at = hoursFromNow(-1);
    const sorted = sortStationRows([
      action({ id: "med", kind: "medical_review", urgency: "imminent", dueAt: at }),
      action({ id: "roll", kind: "roll_call_unfinished", urgency: "imminent", dueAt: at }),
    ]);
    expect(sorted.map((entry) => entry.id)).toEqual(["roll", "med"]);
  });
});

describe("roleLensFor", () => {
  it("gives owners and managers no lens, whatever else they hold", () => {
    expect(roleLensFor(["owner"])).toBeNull();
    expect(roleLensFor(["manager", "instructor", "captain"])).toBeNull();
  });

  it("leads instructors with sessions, boat crew with their boat", () => {
    expect(roleLensFor(["instructor"])).toBe("sessions");
    expect(roleLensFor(["captain"])).toBe("boat");
    expect(roleLensFor(["divemaster"])).toBe("boat");
    // Instructor wins for someone holding both, matching switcher precedence.
    expect(roleLensFor(["captain", "instructor"])).toBe("sessions");
    expect(roleLensFor(["diver"])).toBeNull();
    expect(roleLensFor([])).toBeNull();
  });
});

describe("roll-call gap ranking (DOM-H3)", () => {
  it("ranks a diver who did not come back above every other row on the boat", () => {
    // Severity is what breaks the tie once two rows share a `dueAt`. A crew
    // member said a diver is not back aboard; nothing on this queue outranks
    // that, and the unfinished-count row is the strongest thing it has to beat.
    const at = hoursFromNow(-1);
    const sorted = sortStationRows([
      action({ id: "dock", kind: "roll_call_departure_open", urgency: "imminent", dueAt: at }),
      action({ id: "none", kind: "roll_call_not_started", urgency: "imminent", dueAt: at }),
      action({ id: "open", kind: "roll_call_unfinished", urgency: "imminent", dueAt: at }),
      action({ id: "missing", kind: "roll_call_missing_diver", urgency: "imminent", dueAt: at }),
      action({ id: "crewOpen", kind: "roll_call_crew_unfinished", urgency: "imminent", dueAt: at }),
      action({ id: "crewMissing", kind: "roll_call_missing_crew", urgency: "imminent", dueAt: at }),
      action({ id: "med", kind: "medical_review", urgency: "imminent", dueAt: at }),
    ]);
    // The four after-dive kinds lead — a crew member who did not come back sits
    // beside the diver row, not below the clerical ones —
    // then the diver blocker, and the two dock-count kinds ride last.
    expect(sorted.map((entry) => entry.id)).toEqual([
      "missing",
      "crewMissing",
      "open",
      "crewOpen",
      "med",
      "dock",
      "none",
    ]);
  });

  it("pins the after-dive gaps to the top band and drops the dock counts a band", () => {
    // An unfinished dock count is real work, but it is not "a person may be in
    // the water" — putting both in the same band is what turns the red row into
    // wallpaper.
    expect(rollCallGapUrgency("missing_diver", false)).toBe("imminent");
    expect(rollCallGapUrgency("after_dive_uncounted", false)).toBe("imminent");
    // Crew ride the identical schedule: a crew member is not less findable
    // than a customer.
    expect(rollCallGapUrgency("missing_crew", false)).toBe("imminent");
    expect(rollCallGapUrgency("crew_uncounted", false)).toBe("imminent");
    expect(rollCallGapUrgency("departure_uncounted", false)).toBe("now");
    expect(rollCallGapUrgency("no_roll_call", false)).toBe("now");
  });

  it("ages an unclosed after-dive count down a band instead of to nothing", () => {
    // Past the dock-work window the row used to vanish outright, with nothing
    // anywhere recording that a count had never closed. It degrades instead.
    expect(rollCallGapUrgency("missing_diver", true)).toBe("soon");
    expect(rollCallGapUrgency("after_dive_uncounted", true)).toBe("soon");
    expect(rollCallGapUrgency("missing_crew", true)).toBe("soon");
    expect(rollCallGapUrgency("crew_uncounted", true)).toBe("soon");
  });
});

describe("filterActionsForRoles", () => {
  const sampleActions = [
    action({ id: "1", kind: "roll_call_missing_diver" }),
    action({ id: "2", kind: "dive_prep" }),
    action({ id: "3", kind: "nitrox_gate" }),
    action({ id: "4", kind: "certification" }),
    action({ id: "5", kind: "waiver" }),
    action({ id: "6", kind: "payment" }),
    action({ id: "7", kind: "seat_wanted" }),
    action({ id: "8", kind: "gear_due_back" }),
  ];

  it("shows all actions to an owner", () => {
    const result = filterActionsForRoles(sampleActions, ["owner"]);
    expect(result).toHaveLength(8);
  });

  it("shows all actions to a manager", () => {
    const result = filterActionsForRoles(sampleActions, ["manager"]);
    expect(result).toHaveLength(8);
  });

  it("filters out clerical and commercial rows for a captain", () => {
    const result = filterActionsForRoles(sampleActions, ["captain"]);
    expect(result.map((a) => a.id)).toEqual(["1", "2", "3", "8"]);
  });

  it("filters out clerical and commercial rows for a divemaster", () => {
    const result = filterActionsForRoles(sampleActions, ["divemaster"]);
    expect(result.map((a) => a.id)).toEqual(["1", "2", "3", "8"]);
  });

  it("shows certs and waivers to an instructor but withholds payment and deals", () => {
    const result = filterActionsForRoles(sampleActions, ["instructor"]);
    expect(result.map((a) => a.id)).toEqual(["1", "2", "3", "4", "5", "8"]);
  });

  it("shows the union for a person holding multiple roles", () => {
    const result = filterActionsForRoles(sampleActions, ["captain", "instructor"]);
    expect(result.map((a) => a.id)).toEqual(["1", "2", "3", "4", "5", "8"]);
  });

  it("returns the whole queue when there is no viewer to filter for", () => {
    // **Not a fail-open default — the absence of a viewer.** The lens narrows a
    // screen to the person reading it, and the two callers that render one
    // (`src/app/shop/[shopSlug]/page.tsx`) always pass `session.user.roles`,
    // which `requireStaffSession` guarantees is non-empty. A call with no
    // viewer is a reading of the shop's whole day, and one that dropped every
    // owed refund because nobody was looking would be a falsified reading
    // rather than a tightened gate.
    const noRoles = filterActionsForRoles(sampleActions, undefined);
    expect(noRoles).toHaveLength(8);
    expect(filterActionsForRoles(sampleActions, [])).toHaveLength(8);
  });
});

describe("assembleDaySpine", () => {
  it("files a row under the station of the trip it names, and a row with no trip at the desk", () => {
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        actions: [
          action({ id: "on-boat", departure: boat("t1") }),
          action({ id: "at-desk", kind: "reviews_pending", departure: undefined }),
        ],
      },
      { departures: [], actions: [] },
    );
    expect(spine.stations.map((station) => station.rows.map((row) => row.id))).toEqual([
      ["on-boat"],
    ]);
    expect(spine.desk.map((row) => row.id)).toEqual(["at-desk"]);
  });

  it("orders stations by the clock, whoever is reading", () => {
    // The departure board led with the boat the signed-in staffer crewed. The
    // spine does not: a clock that puts 1:00 PM above 7:00 AM for one reader is
    // no longer a clock (a deliberate change, decision 4).
    const spine = assembleDaySpine(
      {
        departures: [
          departure({ tripId: "afternoon", startsAt: hoursFromNow(6), endsAt: hoursFromNow(9) }),
          departure({ tripId: "morning", startsAt: hoursFromNow(1), endsAt: hoursFromNow(4) }),
        ],
        actions: [],
      },
      { departures: [], actions: [] },
    );
    expect(spine.stations.map((station) => station.tripId)).toEqual(["morning", "afternoon"]);
  });

  it("reads two boats at the same minute by title, whatever ids the seed minted", () => {
    // An id-only tiebreak swapped two 7:30 cards between two CI runs: ids are
    // fresh per seed, so the same board came out in two orders.
    const at = hoursFromNow(1);
    for (const [first, second] of [
      ["a-id", "z-id"],
      ["z-id", "a-id"],
    ]) {
      const spine = assembleDaySpine(
        {
          departures: [
            departure({
              tripId: first,
              title: "Two-Tank Reef",
              startsAt: at,
              endsAt: hoursFromNow(4),
            }),
            departure({
              tripId: second,
              title: "Morning Two-Tank",
              startsAt: at,
              endsAt: hoursFromNow(4),
            }),
          ],
          actions: [],
        },
        { departures: [], actions: [] },
      );
      expect(spine.stations.map((station) => station.title)).toEqual([
        "Morning Two-Tank",
        "Two-Tank Reef",
      ]);
    }
  });

  it("ranks a station's rows danger, then warning, then quiet", () => {
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        actions: [
          action({ id: "quiet", kind: "dive_prep", departure: boat("t1") }),
          action({ id: "danger", kind: "medical_review", departure: boat("t1") }),
          action({ id: "warning", kind: "waiver", departure: boat("t1") }),
        ],
      },
      { departures: [], actions: [] },
    );
    expect(spine.stations[0]?.rows.map((row) => row.id)).toEqual(["danger", "warning", "quiet"]);
  });

  it("flattens the crew to names and carries the station's own site, boat and price", () => {
    const spine = assembleDaySpine(
      {
        departures: [
          departure({ crew: [{ fullName: "Keiko Tanaka" }, { fullName: "Sal Moretti" }] }),
        ],
        actions: [],
      },
      { departures: [], actions: [] },
    );
    expect(spine.stations[0]?.crewNames).toEqual(["Keiko Tanaka", "Sal Moretti"]);
    expect(spine.stations[0]?.siteName).toBe("Molasses Reef");
    expect(spine.stations[0]?.boatName).toBe("Mantis II");
    expect(spine.stations[0]?.priceCents).toBe(9500);
  });

  it("hangs tomorrow's rows off tomorrow's own departures, and counts the rest as the week", () => {
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        actions: [
          action({ id: "today", departure: boat("t1") }),
          action({ id: "tomorrow", departure: boat("t2") }),
          action({ id: "friday", departure: boat("t9") }),
        ],
      },
      { departures: [departure({ tripId: "t2", startsAt: hoursFromNow(26) })], actions: [] },
    );
    expect(spine.tomorrow.stations.map((station) => station.tripId)).toEqual(["t2"]);
    expect(spine.tomorrow.stations[0]?.rows.map((row) => row.id)).toEqual(["tomorrow"]);
    expect(spine.tomorrow.jobs).toBe(1);
    expect(spine.week.jobs).toBe(1);
  });

  it("lists a boat that is out in Needs you, not under the week's count", () => {
    // A departure an hour past sailing has no live station any more, and its
    // rows used to fall through to the week's count: a blocked diver aboard,
    // or a diver recorded not back, was a number behind a link.
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        actions: [
          action({ id: "aboard", kind: "blocked_aboard", departure: boat("out") }),
          action({ id: "friday", departure: boat("t9") }),
        ],
        outTripIds: ["out"],
      },
      { departures: [], actions: [] },
    );
    expect(spine.desk.map((row) => row.id)).toEqual(["aboard"]);
    expect(spine.week.jobs).toBe(1);
    expect(spineJobCount(spine)).toBe(2);
  });

  it("lists an open after-dive count on a boat that is back in Needs you, not the week", () => {
    // Crew tapped home with a diver still recorded not back, or last night's
    // boat inside the residue window: no station, not out, and still a person
    // who may be in the water.
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        actions: [
          action({
            id: "roll-call:back:missing_diver:after_dive_1",
            kind: "roll_call_missing_diver",
            departure: boat("back"),
          }),
          action({
            id: "roll-call:back:missing_crew:after_dive_1",
            kind: "roll_call_missing_crew",
            departure: boat("back"),
          }),
          action({
            id: "roll-call:back:after_dive_uncounted:after_dive_1",
            kind: "roll_call_unfinished",
            departure: boat("back"),
          }),
        ],
      },
      { departures: [], actions: [] },
    );
    expect(spine.desk.map((row) => row.id).sort()).toEqual([
      "roll-call:back:after_dive_uncounted:after_dive_1",
      "roll-call:back:missing_crew:after_dive_1",
      "roll-call:back:missing_diver:after_dive_1",
    ]);
    expect(spine.week.jobs).toBe(0);
    expect(spineJobCount(spine)).toBe(3);
  });

  it("leaves a returned boat's dock paperwork in the week's count", () => {
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        actions: [
          action({
            id: "roll-call:back:departure_uncounted:departure",
            kind: "roll_call_departure_open",
            departure: boat("back"),
          }),
        ],
      },
      { departures: [], actions: [] },
    );
    expect(spine.desk).toEqual([]);
    expect(spine.week.jobs).toBe(1);
  });

  it("keeps an after-dive count on its station while the boat still has one", () => {
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        actions: [
          action({ id: "missing", kind: "roll_call_missing_diver", departure: boat("t1") }),
        ],
      },
      { departures: [], actions: [] },
    );
    expect(spine.stations[0]?.rows.map((row) => row.id)).toEqual(["missing"]);
    expect(spine.desk).toEqual([]);
  });

  it("keeps a boat's rows on its station while it still has one", () => {
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        actions: [action({ id: "on-boat", departure: boat("t1") })],
        outTripIds: ["t1"],
      },
      { departures: [], actions: [] },
    );
    expect(spine.stations[0]?.rows.map((row) => row.id)).toEqual(["on-boat"]);
    expect(spine.desk).toEqual([]);
  });

  it("counts every row exactly once, wherever its boat sails", () => {
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        actions: [
          action({ id: "today", departure: boat("t1") }),
          action({ id: "tomorrow", departure: boat("t2") }),
          action({ id: "friday", departure: boat("t9") }),
          action({ id: "desk", departure: undefined }),
        ],
      },
      { departures: [departure({ tripId: "t2" })], actions: [] },
    );
    expect(spineJobCount(spine)).toBe(4);
  });

  it("renders no station for a day with no departures", () => {
    const spine = assembleDaySpine(
      { departures: [], actions: [action({ id: "desk", departure: undefined })] },
      { departures: [], actions: [] },
    );
    expect(spine.stations).toEqual([]);
    expect(spine.tomorrow.stations).toEqual([]);
    expect(spine.desk).toHaveLength(1);
  });
});

describe("sortStationRows", () => {
  it("does not mutate its input", () => {
    const input = [
      action({ id: "quiet", kind: "dive_prep" }),
      action({ id: "danger", kind: "medical_review" }),
    ];
    sortStationRows(input);
    expect(input.map((row) => row.id)).toEqual(["quiet", "danger"]);
  });
});

/**
 * **Saying hello is not a job**. A greeting has no done
 * state, so it is a line on the departure card (`SpineDeparture.welcome`) and
 * the roster's own cue, never a Needs you row or a number in its count.
 */
describe("saying hello", () => {
  it("is not a kind the queue can hold", () => {
    expect(Object.keys(ACTION_KIND_META)).not.toContain("say_hello");
    expect(Object.keys(KIND_AUDIENCE)).not.toContain("say_hello");
  });
});

/**
 * **A waiting diver reaches everyone**. The inbox has no owner/manager gate,
 * so the row follows. Pinned per role rather than
 * left to the registry literal, because the failure this guards against is
 * quiet: a narrowed row does not error, it just stops telling the person at
 * the dock that a diver is waiting.
 */
describe("the unanswered-messages row", () => {
  it("reaches every staff role, because every staff role may answer it", () => {
    for (const role of [
      "owner",
      "manager",
      "instructor",
      "divemaster",
      "captain",
      "crew",
    ] as const) {
      expect(filterActionsForRoles([action({ kind: "unanswered_messages" })], [role])).toHaveLength(
        1,
      );
    }
  });
});

/**
 * **The desk fixes a bounce**. `resendConfirmationAction` is
 * open to every staff role, like the invoice and waiver resends, so the row
 * that offers it is too. A row narrower than its action hides a fixable bounce
 * from the person standing at the counter.
 */
describe("the failed-email row", () => {
  it("reaches every staff role, because every staff role may resend it", () => {
    for (const role of [
      "owner",
      "manager",
      "instructor",
      "assistant_instructor",
      "divemaster",
      "captain",
      "crew",
    ] as const) {
      expect(filterActionsForRoles([action({ kind: "email_delivery" })], [role])).toHaveLength(1);
    }
  });
});

/**
 * **The quiet day** — the composition's other silence, and the one that decides
 * whether the spine renders at all (SPEC 6c's pinned pair, "A quiet day at the
 * dock." over "No boats today, and nothing is waiting on you.").
 */
describe("spineIsQuiet", () => {
  const empty = () =>
    assembleDaySpine({ departures: [], actions: [] }, { departures: [], actions: [] });

  it("collapses a day with no boat and nothing waiting anywhere", () => {
    expect(spineIsQuiet(empty(), false, 0)).toBe(true);
  });

  it("is not quiet while a boat is on the spine, however clear it is", () => {
    const spine = assembleDaySpine(
      { departures: [departure()], actions: [] },
      { departures: [], actions: [] },
    );
    expect(spineIsQuiet(spine, false, 1)).toBe(false);
  });

  it("is not quiet while a job waits at the desk, on tomorrow, or later in the week", () => {
    const desk = assembleDaySpine(
      {
        departures: [],
        actions: [action({ id: "stuck", kind: "stuck_payment_operation", departure: undefined })],
      },
      { departures: [], actions: [] },
    );
    expect(spineIsQuiet(desk, false, 0)).toBe(false);

    const week = assembleDaySpine(
      { departures: [], actions: [action({ id: "later", kind: "waiver", departure: boat("t9") })] },
      { departures: [], actions: [] },
    );
    expect(spineIsQuiet(week, false, 0)).toBe(false);

    const tomorrow = assembleDaySpine(
      {
        departures: [],
        actions: [action({ id: "tmw", kind: "waiver", departure: boat("t2") })],
      },
      { departures: [departure({ tripId: "t2" })], actions: [] },
    );
    expect(spineIsQuiet(tomorrow, false, 0)).toBe(false);
  });

  it("is not quiet on an evening whose only boat is already home", () => {
    // The spine's stations are forward-looking, so a departure that ended an
    // hour ago is not on them — and a page collapsing to "No boats today" over
    // a settled station is the same lie the desk-row clause below refuses (ADR
    // 20260827-clearwater-surface-language, decision 4).
    expect(spineIsQuiet(empty(), false, 1)).toBe(false);
  });

  it("is not quiet while a presence-derived desk row stands, which no job count can see", () => {
    // "Nothing is waiting on you" over a payments row the reader can see on the
    // same screen is a lie (ADR 20260827-first-light, decision 6).
    expect(spineIsQuiet(empty(), true, 0)).toBe(false);
  });

  it("is never quiet on a shop's first morning — the two compositions are exclusive", () => {
    // **The pin** (slice 10d, ADR 20260827-first-light, decision 6). A shop
    // that has never had a board is not having a quiet day: its spine is empty
    // by every other measure here, and the setup ledger leads it. Collapsing to
    // "A quiet day at the dock." over the three steps that are the whole screen
    // answers a question the owner never asked.
    expect(spineIsQuiet(empty(), false, 0, true)).toBe(false);
    expect(spineIsQuiet(empty(), false, 0, false)).toBe(true);
  });
});
