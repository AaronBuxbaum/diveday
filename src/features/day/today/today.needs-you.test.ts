import { describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { ACTION_KIND_META } from "./action-kind-meta";
import {
  assembleDaySpine,
  factOfScaleFor,
  groupByDeparture,
  readNeedsYou,
  sortStationRows,
  spineJobCount,
  todaysBoatsAreClear,
} from "./day-spine";
import {
  collapseEmailDeliveries,
  collapseOwedRefunds,
  crewClashPhase,
  filterActionsForRoles,
  type OwedRefundInput,
  roleLensFor,
  type TodayAction,
} from "./today";
import { boat, departure, hoursFromNow, NOW } from "./today.test-support";

const EN = staffTranslator("en-US");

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

/**
 * The morning good-news moment (principles.md §3, and the coral budget's "The
 * home, morning" row). Every case here is a **silence** as much as a sentence:
 * this line renders nothing at all when it is not true, which is the whole
 * discipline the ADR's coral table is enforcing.
 */
describe("todaysBoatsAreClear", () => {
  const spineWith = (rows: TodayAction[], desk: TodayAction[] = []) =>
    assembleDaySpine(
      {
        departures: [departure()],
        actions: [...rows, ...desk],
      },
      { departures: [], actions: [] },
    );

  it("fires once today's boats carry nothing pressing but work remains elsewhere", () => {
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        actions: [
          action({ id: "quiet", kind: "dive_prep", departure: boat("t1") }),
          action({ id: "later", kind: "waiver", departure: boat("t9") }),
        ],
      },
      { departures: [], actions: [] },
    );
    expect(todaysBoatsAreClear(spine)).toBe(true);
  });

  it("stays silent while a station still carries a warning or a danger row", () => {
    expect(
      todaysBoatsAreClear(spineWith([action({ id: "w", kind: "waiver", departure: boat("t1") })])),
    ).toBe(false);
    expect(
      todaysBoatsAreClear(
        spineWith([action({ id: "d", kind: "medical_review", departure: boat("t1") })]),
      ),
    ).toBe(false);
  });

  it("stays silent while the desk group carries one", () => {
    // The desk is today's work too — a stuck payment operation is not "the
    // boats are clear" just because it has no boat.
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        actions: [
          action({ id: "quiet", kind: "dive_prep", departure: boat("t1") }),
          action({ id: "stuck", kind: "stuck_payment_operation", departure: undefined }),
          action({ id: "later", kind: "waiver", departure: boat("t9") }),
        ],
      },
      { departures: [], actions: [] },
    );
    expect(todaysBoatsAreClear(spine)).toBe(false);
  });

  it("renders nothing on a day with no boats at all", () => {
    const spine = assembleDaySpine(
      { departures: [], actions: [action({ id: "later", kind: "waiver", departure: boat("t9") })] },
      { departures: [], actions: [] },
    );
    expect(todaysBoatsAreClear(spine)).toBe(false);
  });

  it("yields to the other good-news moment when nothing is waiting anywhere", () => {
    // "Nothing is waiting on you" is the whole-week moment; the two have never
    // both rendered at once, and this is what keeps that true.
    const spine = assembleDaySpine(
      { departures: [departure()], actions: [] },
      { departures: [], actions: [] },
    );
    expect(spineJobCount(spine)).toBe(0);
    expect(todaysBoatsAreClear(spine)).toBe(false);
  });
});

/**
 * **Today's sentence, its "Needs you" count and the all-clear line are one
 * reading, for every role**.
 *
 * The regression: a captain's Today said "Nothing needs you before the 6:30 PM
 * leaves the dock" directly above "Needs you · 2 things" about that boat, and
 * "Today's boats are all clear" under a card saying "1 blocked". The sentence
 * counted warning rows across the shop, the list counted the reader's lens,
 * and the line ignored the blocked diver the lens had withheld.
 *
 * Each role below reads the day the page reads it: the queue filtered for the
 * role (`filterActionsForRoles`), the lens the page passes (`roleLensFor`:
 * a crew lens names the boats the reader crews, everyone else names none).
 */
describe("readNeedsYou, one reading for every role", () => {
  const evening = departure({
    tripId: "t1",
    title: "Two-Tank Reef",
    blocked: 1,
    booked: 11,
  });
  const queue = [
    // The blocked diver's fix: the desk's, withheld from a captain's lens.
    action({ id: "waiver", kind: "waiver", subject: "Priya", departure: boat("t1") }),
    action({ id: "prep", kind: "dive_prep", subject: "4 sizes", departure: boat("t1") }),
    action({ id: "fill", kind: "seat_wanted", subject: "3 seats", departure: boat("t1") }),
    action({ id: "messages", kind: "unanswered_messages", subject: "3", departure: undefined }),
  ];
  const ROLES = [
    { role: "owner", crews: false },
    { role: "captain", crews: true },
    { role: "divemaster", crews: true },
    { role: "instructor", crews: false },
  ] as const;

  function readFor(role: (typeof ROLES)[number]) {
    const visibleActions = filterActionsForRoles(queue, [role.role]);
    const spine = assembleDaySpine(
      { departures: [evening], actions: visibleActions },
      { departures: [], actions: [] },
    );
    const lens = roleLensFor([role.role]);
    return readNeedsYou(spine, {
      crewedTripIds: lens === "boat" && role.crews ? ["t1"] : [],
      readerPersonId: "me",
      blocked: 1,
      now: NOW,
    });
  }

  it.each(ROLES)(
    "the $role's sentence counts exactly the list's rows about the next boat",
    (role) => {
      const reading = readFor(role);
      expect(reading.next?.tripId).toBe("t1");
      const aboutNext = reading.lead.filter((row) => row.departure?.tripId === "t1");
      expect(reading.dueBeforeNext).toBe(aboutNext.length);
      // The list says how long it is with the same rows it draws.
      expect(reading.count).toBe(reading.lead.length);
      // "Nothing needs you before the 6:30 PM" can never sit over rows about it.
      if (aboutNext.length > 0) expect(reading.dueBeforeNext).toBeGreaterThan(0);
    },
  );

  it.each(ROLES)(
    "never tells the $role today's boats are clear while one carries a blocked diver",
    (role) => {
      expect(readFor(role).boatsClear).toBe(false);
    },
  );

  it("reads the captain's day as the captain's list: one thing, before the boat", () => {
    const reading = readFor({ role: "captain", crews: true });
    // No greeting row: saying hello is a line on the card.
    expect(reading.lead.map((row) => row.id)).toEqual(["prep"]);
    expect(reading.count).toBe(1);
    expect(reading.dueBeforeNext).toBe(1);
    // The desk's messages fold behind one line; they are not the boat's.
    expect(reading.folded?.map((row) => row.id)).toEqual(["messages"]);
  });

  it("reads the owner's day whole, with the desk's row counted but not as due before the boat", () => {
    const reading = readFor({ role: "owner", crews: false });
    expect(reading.count).toBe(4);
    expect(reading.dueBeforeNext).toBe(3);
    expect(reading.folded).toBeNull();
  });

  it("counts the whole list once every boat is away, drafts and the payments row with it", () => {
    const spine = assembleDaySpine(
      {
        departures: [departure({ startsAt: hoursFromNow(-3), endsAt: hoursFromNow(1) })],
        actions: [action({ id: "messages", kind: "unanswered_messages", departure: undefined })],
      },
      { departures: [], actions: [] },
    );
    const reading = readNeedsYou(spine, { drafts: 1, paymentsRow: true, now: NOW });
    expect(reading.next).toBeNull();
    expect(reading.count).toBe(3);
    expect(reading.dueBeforeNext).toBe(3);
  });

  it("still earns the all-clear on a day with nothing pressing and nobody blocked", () => {
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        actions: [action({ id: "prep", kind: "dive_prep", departure: boat("t1") })],
      },
      { departures: [], actions: [] },
    );
    expect(readNeedsYou(spine, { now: NOW }).boatsClear).toBe(true);
    expect(readNeedsYou(spine, { now: NOW, blocked: 1 }).boatsClear).toBe(false);
  });
});

describe("one fact of scale", () => {
  const seat = (diverName: string, hour: number, seenEarlierThisSeason = false) => ({
    personId: `p-${diverName}`,
    diverName,
    departureAt: new Date(`2026-07-21T${String(hour).padStart(2, "0")}:00:00.000Z`),
    seenEarlierThisSeason,
  });
  const season = { month: 5, day: 1 };

  it("says nothing on an ordinary day", () => {
    expect(
      factOfScaleFor({
        seasonStart: season,
        diversBefore: 42,
        todaySeats: [seat("Ada Lindqvist", 11), seat("Hugo Marsh", 17)],
        firstBoatOfSeason: false,
      }),
    ).toBeNull();
  });

  it("says nothing on a day with no seats and no boat", () => {
    expect(
      factOfScaleFor({
        seasonStart: season,
        diversBefore: 99,
        todaySeats: [],
        firstBoatOfSeason: false,
      }),
    ).toBeNull();
  });

  it("names the seat that crosses the hundred, not the day's first", () => {
    const fact = factOfScaleFor({
      seasonStart: season,
      diversBefore: 98,
      todaySeats: [seat("Ada Lindqvist", 11), seat("Ben Okafor", 11), seat("Hugo Marsh", 17)],
      firstBoatOfSeason: false,
    });
    expect(fact).toEqual({
      kind: "divers",
      count: 100,
      diverName: "Ben Okafor",
      departureAt: new Date("2026-07-21T11:00:00.000Z"),
      seasonStart: season,
    });
  });

  it("says the first hundred a day crosses and never the second", () => {
    const fact = factOfScaleFor({
      seasonStart: season,
      diversBefore: 99,
      todaySeats: Array.from({ length: 105 }, (_, i) => seat(`Diver ${i}`, 11)),
      firstBoatOfSeason: false,
    });
    expect(fact).toMatchObject({ kind: "divers", count: 100, diverName: "Diver 0" });
  });

  it("says nothing when the hundred was passed before today", () => {
    expect(
      factOfScaleFor({
        seasonStart: season,
        diversBefore: 100,
        todaySeats: [seat("Ada Lindqvist", 11)],
        firstBoatOfSeason: false,
      }),
    ).toBeNull();
  });

  it("counts a diver once, however many of today's boats they are on", () => {
    const ada = seat("Ada Lindqvist", 11);
    const fact = factOfScaleFor({
      seasonStart: season,
      diversBefore: 99,
      todaySeats: [ada, { ...ada, departureAt: new Date("2026-07-21T17:00:00.000Z") }],
      firstBoatOfSeason: false,
    });
    // The second seat is the same person, so it never reaches 101 — and the
    // 100th is the first one.
    expect(fact).toMatchObject({ kind: "divers", count: 100, diverName: "Ada Lindqvist" });
  });

  it("does not count a diver who already dived this season", () => {
    expect(
      factOfScaleFor({
        seasonStart: season,
        diversBefore: 99,
        todaySeats: [seat("Ada Lindqvist", 11, true)],
        firstBoatOfSeason: false,
      }),
    ).toBeNull();
  });

  it("names the first diver who is new, past the regulars ahead of them", () => {
    const fact = factOfScaleFor({
      seasonStart: season,
      diversBefore: 99,
      todaySeats: [seat("Ada Lindqvist", 11, true), seat("Ben Okafor", 11), seat("Hugo Marsh", 17)],
      firstBoatOfSeason: false,
    });
    expect(fact).toMatchObject({ kind: "divers", count: 100, diverName: "Ben Okafor" });
  });

  it("lets the season's first boat outrank its hundredth diver", () => {
    expect(
      factOfScaleFor({
        seasonStart: season,
        diversBefore: 99,
        todaySeats: [seat("Ben Okafor", 11)],
        firstBoatOfSeason: true,
      }),
    ).toEqual({ kind: "first_boat", seasonStart: season });
  });
});

/**
 * **Five refunds owed on one cancelled boat is one job, not five** (ADR
 * 20260911-clear-the-deck; principle 9). Each row used to repeat "You
 * cancelled the departure and the money couldn’t go back by card" at equal
 * weight, so a staffer read one fact five times and the five names were the
 * only thing that differed.
 */
describe("collapseOwedRefunds", () => {
  const seat = (overrides: Partial<OwedRefundInput> = {}): OwedRefundInput => ({
    bookingId: "b1",
    diverName: "Ana Ruiz",
    tripId: "t1",
    tripTitle: "Wreck Trip — Spiegel Grove",
    when: "Tue, Jul 21",
    amountCents: 13_200,
    currency: "usd",
    ...overrides,
  });

  it("leaves one owed seat exactly as it was: the diver is the row", () => {
    const [row, ...rest] = collapseOwedRefunds([seat()], "blue-reef", "en-US", EN);
    expect(rest).toHaveLength(0);
    expect(row?.id).toBe("owed-refund:b1");
    expect(row?.subject).toBe("Ana Ruiz");
    expect(row?.detail).toContain("$132.00");
    expect(row?.href).toBe("/shop/blue-reef/trips/t1");
  });

  it("collapses a departure that owes several seats into one row that names them", () => {
    const rows = collapseOwedRefunds(
      [
        seat({ bookingId: "b1", diverName: "Ana Ruiz" }),
        seat({ bookingId: "b2", diverName: "Ben Cole" }),
        seat({ bookingId: "b3", diverName: "Cara Diaz" }),
      ],
      "blue-reef",
      "en-US",
      EN,
    );

    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row?.id).toBe("owed-refunds:t1");
    expect(row?.subject).toBe("3 refunds owed");
    // The money, the boat and everyone waiting — and the sentence about why it
    // is owed exactly once.
    expect(row?.detail).toContain("$396.00");
    expect(row?.detail).toContain("Ana Ruiz, Ben Cole and Cara Diaz");
    expect(row?.detail?.match(/mark each seat refunded/g)).toHaveLength(1);
    expect(row?.href).toBe("/shop/blue-reef/trips/t1");
  });

  it("keeps one row per departure, never one across boats", () => {
    const rows = collapseOwedRefunds(
      [
        seat({ bookingId: "b1" }),
        seat({ bookingId: "b2", diverName: "Ben Cole" }),
        seat({ bookingId: "b3", tripId: "t2", tripTitle: "Night Dive", diverName: "Cara Diaz" }),
      ],
      "blue-reef",
      "en-US",
      EN,
    );
    expect(rows.map((row) => row.id)).toEqual(["owed-refunds:t1", "owed-refund:b3"]);
  });

  it("states no total when one seat has no amount, or the currencies differ", () => {
    // A money figure that is quietly short is the one thing this row may never
    // print: a missing amount is a real recorded state, not a zero.
    const missing = collapseOwedRefunds(
      [seat({ bookingId: "b1" }), seat({ bookingId: "b2", amountCents: null })],
      "blue-reef",
      "en-US",
      EN,
    );
    expect(missing[0]?.detail).not.toContain("$");

    const mixed = collapseOwedRefunds(
      [seat({ bookingId: "b1" }), seat({ bookingId: "b2", currency: "eur" })],
      "blue-reef",
      "en-US",
      EN,
    );
    expect(mixed[0]?.detail).not.toContain("$");
  });
});

describe("collapseEmailDeliveries", () => {
  const issue = (
    name: string,
    overrides: Partial<Parameters<typeof collapseEmailDeliveries>[0][number]> = {},
  ) => ({
    deliveryId: `d-${name}`,
    bookingId: `b-${name}`,
    personId: `p-${name}`,
    fullName: name,
    isWaiver: false,
    status: "failed" as const,
    trip: { id: "t1", startsAt: hoursFromNow(3), label: "Reef Drift · 8:00 AM" },
    ...overrides,
  });

  it("keeps one failed email named, with its own resend", () => {
    const [row, ...rest] = collapseEmailDeliveries([issue("Ana Ruiz")], "blue-reef", NOW, EN);
    expect(rest).toHaveLength(0);
    expect(row?.subject).toBe("Ana Ruiz");
    expect(row?.detail).toBe("Confirmation email didn’t send.");
    expect(row?.actionLabel).toBe("Resend confirmation");
    expect(row?.resend).toEqual({ bookingIds: ["b-Ana Ruiz"] });
    expect(row?.href).toBe("/shop/blue-reef/divers/p-Ana Ruiz");
  });

  it("points a batch over two same-minute boats at the same one, whatever order they arrive in (issue #2176)", () => {
    const at = hoursFromNow(3);
    const pair = [
      issue("Ana", { trip: { id: "t2", startsAt: at, label: "Wreck Trek · 8:00 AM" } }),
      issue("Ben", { trip: { id: "t1", startsAt: at, label: "Reef Drift · 8:00 AM" } }),
    ];
    for (const order of [pair, [...pair].reverse()]) {
      const [row] = collapseEmailDeliveries(order, "blue-reef", NOW, EN);
      expect(row?.href).toBe("/shop/blue-reef/trips/t1");
      expect(row?.resend).toEqual({ bookingIds: ["b-Ben", "b-Ana"] });
    }
  });

  it("batches failures for several people into one row that resends them all", () => {
    const rows = collapseEmailDeliveries(
      [issue("Ana"), issue("Ben"), issue("Cara")],
      "blue-reef",
      NOW,
      EN,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.subject).toBe("3 confirmation emails didn’t send.");
    expect(rows[0]?.detail).toBe("");
    expect(rows[0]?.actionLabel).toBe("Resend confirmations");
    expect(rows[0]?.resend).toEqual({ bookingIds: ["b-Ana", "b-Ben", "b-Cara"] });
    expect(rows[0]?.departure?.tripId).toBe("t1");
  });

  it("batches across boats, naming no single boat when there are several", () => {
    const rows = collapseEmailDeliveries(
      [
        issue("Ana"),
        issue("Ben", { trip: { id: "t2", startsAt: hoursFromNow(1), label: "Night Dive" } }),
      ],
      "blue-reef",
      NOW,
      EN,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.departure).toBeUndefined();
    // The earliest boat's roster is the fallback door.
    expect(rows[0]?.href).toBe("/shop/blue-reef/trips/t2");
    expect(rows[0]?.resend).toEqual({ bookingIds: ["b-Ben", "b-Ana"] });
  });

  it("keeps waiver links and confirmations, and bounces and an unset sender, apart", () => {
    const rows = collapseEmailDeliveries(
      [
        issue("Ana"),
        issue("Ben"),
        issue("Cara", { isWaiver: true }),
        issue("Dev", { isWaiver: true }),
        issue("Eli", { status: "not_configured" }),
      ],
      "blue-reef",
      NOW,
      EN,
    );
    expect(rows.map((row) => row.subject)).toEqual([
      "2 confirmation emails didn’t send.",
      "2 waiver emails didn’t send.",
      "Eli",
    ]);
    expect(rows[1]?.waiver).toEqual({ bookingIds: ["b-Cara", "b-Dev"] });
    expect(rows[1]?.actionLabel).toBe("Resend waivers");
    expect(rows[2]?.detail).toBe("Confirmation email never sent. Email isn’t set up.");
  });
});

describe("crew_clash_sailed against the roll call (H-20260916-may-one-hull-carry, issue #1814)", () => {
  it("never leads a missing diver or a blocked diver aboard, even due earlier", () => {
    // Needs you ranks tone first: every after-dive roll-call row and a blocked
    // diver aboard are danger, the clash a warning, so no date lifts it over
    // them. Among warnings it leads the boarding-time blockers.
    const sorted = sortStationRows([
      action({ id: "nitrox", kind: "nitrox_gate", urgency: "imminent", dueAt: hoursFromNow(1) }),
      action({
        id: "clash",
        kind: "crew_clash_sailed",
        urgency: "imminent",
        dueAt: hoursFromNow(1),
      }),
      action({ id: "aboard", kind: "blocked_aboard", urgency: "imminent", dueAt: hoursFromNow(3) }),
      action({
        id: "missing",
        kind: "roll_call_missing_diver",
        urgency: "imminent",
        dueAt: hoursFromNow(4),
      }),
    ]);
    expect(sorted.map((row) => row.id)).toEqual(["aboard", "missing", "clash", "nitrox"]);
  });

  it("is a warning, like the clash before the boat sails", () => {
    expect(ACTION_KIND_META.crew_clash_sailed.tone).toBe("warning");
    expect(ACTION_KIND_META.crew_clash.tone).toBe("warning");
  });
});

describe("crewClashPhase", () => {
  const dayOne = { startsAt: hoursFromNow(-30), endsAt: hoursFromNow(-26) };
  const dayTwo = { startsAt: hoursFromNow(2), endsAt: hoursFromNow(6) };
  const phaseAt = (
    legs: { startsAt: Date; endsAt: Date }[],
    now: Date,
    departureRollCallRecorded = false,
  ) =>
    crewClashPhase({
      legs,
      departureStartsAt: legs[0]?.startsAt ?? now,
      departureRollCallRecorded,
      now,
    });

  it("is ahead while the clashing leg is still to sail, even when an earlier leg is home", () => {
    expect(phaseAt([dayOne, dayTwo], NOW)).toEqual({ phase: "ahead", leg: dayTwo });
  });

  it("turns out an hour after the leg's start, and silent once it is home", () => {
    const fromStart = (hours: number) => new Date(dayTwo.startsAt.getTime() + hours * 3_600_000);
    expect(phaseAt([dayTwo], fromStart(0.5))?.phase).toBe("ahead");
    expect(phaseAt([dayTwo], fromStart(1))?.phase).toBe("out");
    expect(phaseAt([dayTwo], fromStart(4.9))?.phase).toBe("out");
    expect(phaseAt([dayTwo], fromStart(5))).toBeNull();
  });

  it("takes the crew's departure roll call over the clock, for the first leg only", () => {
    const leg = { startsAt: hoursFromNow(-0.25), endsAt: hoursFromNow(3) };
    expect(phaseAt([leg], NOW, true)?.phase).toBe("out");
    expect(phaseAt([leg], NOW, false)?.phase).toBe("ahead");
    const later = { startsAt: hoursFromNow(-0.25), endsAt: hoursFromNow(3) };
    expect(
      crewClashPhase({
        legs: [later],
        departureStartsAt: hoursFromNow(-24),
        departureRollCallRecorded: true,
        now: NOW,
      })?.phase,
    ).toBe("ahead");
  });

  it("says nothing once every clashing leg is home", () => {
    expect(phaseAt([dayOne], NOW)).toBeNull();
  });
});

describe("assembleDaySpine and a boat that is out but no station", () => {
  it("files its rows at the desk, never into the week's count", () => {
    const spine = assembleDaySpine(
      {
        departures: [departure()],
        outTripIds: ["gone", "t1"],
        actions: [
          action({ id: "out", kind: "crew_clash_sailed", departure: boat("gone", "Wreck") }),
          action({ id: "station", departure: boat("t1") }),
          action({ id: "friday", departure: boat("t9") }),
        ],
      },
      { departures: [], actions: [] },
    );
    expect(spine.desk.map((row) => row.id)).toEqual(["out"]);
    expect(spine.desk[0]?.departure?.label).toBe("Wreck");
    // A boat still out and still a station keeps its row on the station.
    expect(spine.stations[0]?.rows.map((row) => row.id)).toEqual(["station"]);
    expect(spine.week.jobs).toBe(1);
  });
});

describe("the boat's emergency kit on Today (dive-domain review 2026-10-09)", () => {
  const kit = action({
    id: "boat-safety-kit:t1",
    kind: "boat_safety_kit",
    departure: { tripId: "t1", label: "Reef · 8:00 AM" },
    urgency: "now",
  });

  it("is danger, and every role on the boat sees it", () => {
    expect(ACTION_KIND_META.boat_safety_kit.tone).toBe("danger");
    for (const role of ["crew", "captain", "divemaster", "assistant_instructor"] as const) {
      expect(filterActionsForRoles([kit], [role])).toEqual([kit]);
    }
  });

  it("ranks above unanswered messages and reviews waiting", () => {
    const sorted = sortStationRows([
      action({ id: "reviews", kind: "reviews_pending", urgency: "now" }),
      action({ id: "messages", kind: "unanswered_messages", urgency: "now" }),
      kit,
    ]);
    expect(sorted.map((row) => row.id)[0]).toBe("boat-safety-kit:t1");
  });

  it("keeps the boat errands the owner's, a paper due quiet and expired kit a warning", () => {
    const due = action({ id: "papers", kind: "boat_papers_due", urgency: "later" });
    const lapsed = action({ id: "lapsed", kind: "boat_safety_expired" });
    expect(ACTION_KIND_META.boat_papers_due.tone).toBe("neutral");
    expect(ACTION_KIND_META.boat_safety_expired.tone).toBe("warning");
    expect(filterActionsForRoles([due, lapsed], ["crew"])).toEqual([]);
    expect(filterActionsForRoles([due, lapsed], ["manager"])).toHaveLength(2);
  });
});

describe("groupByDeparture", () => {
  it("says each boat once, keeps the rank inside it, and puts the desk last", () => {
    const rows = sortStationRows([
      action({ id: "messages", kind: "unanswered_messages", subject: "3", departure: undefined }),
      action({ id: "waiver-late", kind: "waiver", subject: "Ana", departure: boat("late") }),
      action({ id: "medical", kind: "medical_review", subject: "Bo", departure: boat("early") }),
      action({ id: "prep", kind: "dive_prep", subject: "4 sizes", departure: boat("early") }),
    ]);
    const groups = groupByDeparture(rows);
    expect(groups.map((group) => group.departure?.tripId ?? "desk")).toEqual([
      "early",
      "late",
      "desk",
    ]);
    expect(groups[0]?.rows.map((row) => row.id)).toEqual(["medical", "prep"]);
    expect(groups.flatMap((group) => group.rows)).toHaveLength(rows.length);
  });

  it("draws no desk group when every row is about a boat", () => {
    const groups = groupByDeparture([action({ id: "w", kind: "waiver", departure: boat("t1") })]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.departure?.tripId).toBe("t1");
  });
});
