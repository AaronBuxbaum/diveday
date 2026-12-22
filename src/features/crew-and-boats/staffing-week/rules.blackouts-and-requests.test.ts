import { describe, expect, it } from "vitest";
import type { CrewAssignmentRequest } from "@/lib/crew-and-boats/crew-requests";
import { type StaffGapCode, staffWeek, type WeekGap } from "./rules";
import { MONDAY, person, THURSDAY, TZ } from "./rules.test-support";

/**
 * The crew's own half of the week (ADR 20260902-crew-requests-and-blackouts). The assembly's job is
 * to place two new
 * facts and to answer one question — may this reader ask for that departure —
 * with the same rule the write uses.
 */
describe("blackouts and requests", () => {
  const KEIKO = person();
  const GAP: WeekGap = {
    tripId: "trip-gap",
    title: "Spiegel Grove",
    gap: "uncrewed_departure",
    // 1:00 PM Thursday, Key Largo.
    meetings: [
      {
        startsAt: new Date("2026-08-27T17:00:00.000Z"),
        endsAt: new Date("2026-08-27T21:00:00.000Z"),
      },
    ],
  };
  const AWAY = {
    id: "block-1",
    personId: "person-1",
    startsOn: "2026-08-27",
    endsOn: "2026-08-28",
    note: "Family",
  };
  const BEFORE = new Date("2026-08-20T00:00:00.000Z");
  /** One ask on `GAP`. A divemaster by default. */
  const askOn = (overrides: Partial<CrewAssignmentRequest> = {}): CrewAssignmentRequest => ({
    id: "r1",
    tripId: GAP.tripId,
    personId: "person-1",
    personName: "Keiko Tanaka",
    inWaterRole: "certified_assistant",
    state: "pending",
    requestedAt: BEFORE,
    ...overrides,
  });

  it("draws a person's own days away in their own row, and nobody else's", () => {
    const week = staffWeek({
      people: [KEIKO, { ...KEIKO, personId: "person-2", name: "Sal Moretti", shifts: [] }],
      gaps: [],
      weekStart: MONDAY,
      timeZone: TZ,
      today: THURSDAY,
      blocks: [AWAY],
      now: BEFORE,
    });
    const keiko = week.people.find((person) => person.personId === "person-1");
    const sal = week.people.find((person) => person.personId === "person-2");
    expect(keiko?.days.filter((day) => day.away.length > 0).map((day) => day.date)).toEqual([
      "2026-08-27",
      "2026-08-28",
    ]);
    expect(sal?.days.every((day) => day.away.length === 0)).toBe(true);
  });

  it("warns on a departure the person crews across days they said they were away", () => {
    const crewing = {
      ...KEIKO,
      crewingTrips: [
        {
          tripId: "trip-1",
          title: "Spiegel Grove",
          meetings: [
            {
              startsAt: new Date("2026-08-28T17:00:00.000Z"),
              endsAt: new Date("2026-08-28T21:00:00.000Z"),
            },
          ],
        },
      ],
    };
    const week = staffWeek({
      people: [crewing],
      gaps: [],
      weekStart: MONDAY,
      timeZone: TZ,
      today: THURSDAY,
      blocks: [AWAY],
      now: BEFORE,
    });
    const friday = week.people[0]?.days.find((day) => day.date === "2026-08-28");
    expect(friday?.crewing[0]?.awayBlocks.map((block) => block.id)).toEqual(["block-1"]);
  });

  it("leaves a departure they crew outside the range unwarned", () => {
    const crewing = {
      ...KEIKO,
      crewingTrips: [
        {
          tripId: "trip-1",
          title: "Molasses Reef",
          meetings: [
            {
              startsAt: new Date("2026-08-25T12:00:00.000Z"),
              endsAt: new Date("2026-08-25T17:00:00.000Z"),
            },
          ],
        },
      ],
    };
    const week = staffWeek({
      people: [crewing],
      gaps: [],
      weekStart: MONDAY,
      timeZone: TZ,
      today: THURSDAY,
      blocks: [AWAY],
      now: BEFORE,
    });
    const tuesday = week.people[0]?.days.find((day) => day.date === "2026-08-25");
    expect(tuesday?.crewing[0]?.awayBlocks).toEqual([]);
  });

  it("offers the ask only when the write would take it", () => {
    const ask = (extra: Parameters<typeof staffWeek>[0]) =>
      staffWeek(extra).gapDays.flatMap((day) => day.gaps)[0]?.viewerMayRequest;
    const base = {
      people: [KEIKO],
      gaps: [GAP],
      weekStart: MONDAY,
      timeZone: TZ,
      today: THURSDAY,
      now: BEFORE,
    } as const;

    expect(
      ask({ ...base, viewer: { personId: "person-1", isCrew: true, holdsInstructorRole: true } }),
    ).toBe(true);
    // Nobody reading: the affordance is not offered to a page that has no
    // viewer to speak of (every caller written before this slice).
    expect(ask({ ...base })).toBe(false);
    // The blackout the write refuses on — GAP meets on the 27th.
    expect(
      ask({
        ...base,
        viewer: { personId: "person-1", isCrew: true, holdsInstructorRole: true },
        blocks: [{ ...AWAY, startsOn: "2026-08-27", endsOn: "2026-08-27" }],
      }),
    ).toBe(false);
    // And an ask already on file.
    expect(
      ask({
        ...base,
        viewer: { personId: "person-1", isCrew: true, holdsInstructorRole: true },
        requests: [askOn()],
      }),
    ).toBe(false);
  });

  it("hangs a request on the departure it is for, and on no other", () => {
    const week = staffWeek({
      people: [KEIKO],
      gaps: [GAP],
      weekStart: MONDAY,
      timeZone: TZ,
      today: THURSDAY,
      now: BEFORE,
      requests: [
        askOn({ personId: "person-2", personName: "Sal Moretti" }),
        askOn({
          id: "r2",
          tripId: "some-other-trip",
          personId: "person-2",
          personName: "Sal Moretti",
        }),
      ],
    });
    const gap = week.gapDays.flatMap((day) => day.gaps)[0];
    expect(gap?.requests.map((request) => request.id)).toEqual(["r1"]);
  });

  /**
   * A divemaster could press "Ask for this one" on an intro/DSD
   * session that was over its ratio, and nothing on the roster said that their
   * being aboard raises an instructor-to-student cap by zero seats. The fix is
   * a word beside the ask, never a refusal of it: the owner chose warn, and a
   * second pair of hands in the water on a DSD session is a legitimate offer.
   */
  it("warns the reader whose ask cannot close an intro-ratio gap, and still offers it", () => {
    const intro: WeekGap = { ...GAP, gap: "over_intro_ratio" };
    const place = (holdsInstructorRole: boolean, gap = intro) =>
      staffWeek({
        people: [KEIKO],
        gaps: [gap],
        weekStart: MONDAY,
        timeZone: TZ,
        today: THURSDAY,
        now: BEFORE,
        viewer: { personId: "person-1", isCrew: true, holdsInstructorRole },
      }).gapDays.flatMap((day) => day.gaps)[0];

    const divemaster = place(false);
    expect(divemaster?.viewerAskWontClose).toBe(true);
    // The failure that matters: the warning must not have quietly become a
    // gate. The ask is offered on exactly the same terms as before.
    expect(divemaster?.viewerMayRequest).toBe(true);

    // Somebody who can close it is told nothing — the line is about them.
    expect(place(true)?.viewerAskWontClose).toBe(false);

    // And the entry-level cap, which a certified assistant does raise, keeps
    // its own word and earns no warning.
    expect(place(false, { ...GAP, gap: "over_ratio" })?.viewerAskWontClose).toBe(false);

    // Past the entry-level ceiling an assistant raises nothing either.
    const ceiling: WeekGap = { ...GAP, gap: "over_ratio_instructor" };
    expect(place(false, ceiling)?.viewerAskWontClose).toBe(true);
    expect(place(true, ceiling)?.viewerAskWontClose).toBe(false);
  });

  /**
   * The half that is easy to move rather than close: the line was
   * computed alongside `viewerMayRequest`, so it lived exactly as long as the
   * button did. A blackout taking it away is right — the ask is not theirs to
   * make, so there is no belief to correct. Having *asked* taking it away is
   * not: "I asked, so that shift is answered" is precisely the belief the line
   * exists against, and a divemaster already rostered on the over-ratio intro
   * session, the most operationally live case there is, never saw it at all.
   */
  it("keeps the fact on the departure after the ask, and for somebody already aboard", () => {
    const gaps = [{ ...GAP, gap: "over_intro_ratio" } as WeekGap];
    const base = {
      people: [KEIKO],
      gaps,
      weekStart: MONDAY,
      timeZone: TZ,
      today: THURSDAY,
      now: BEFORE,
    } as const;
    const divemaster = { personId: "person-1", isCrew: true, holdsInstructorRole: false } as const;
    const place = (extra: Partial<Parameters<typeof staffWeek>[0]>) =>
      staffWeek({ ...base, ...extra }).gapDays.flatMap((day) => day.gaps)[0];

    // No viewer at all: nobody to be wrong about it.
    expect(place({})?.viewerAskWontClose).toBe(false);

    // A blackout the write would refuse on: still hidden, and this is the
    // refusal that *should* hide it.
    const blocked = place({
      viewer: divemaster,
      blocks: [{ ...AWAY, startsOn: "2026-08-27", endsOn: "2026-08-27" }],
    });
    expect(blocked?.viewerMayRequest).toBe(false);
    expect(blocked?.viewerAskWontClose).toBe(false);

    // Having asked: the button is gone, the fact is not.
    const asked = place({ viewer: divemaster, requests: [askOn()] });
    expect(asked?.viewerMayRequest).toBe(false);
    expect(asked?.viewerAskWontClose).toBe(true);

    // Already on the crew of the session that is over ratio.
    const aboard = place({
      viewer: divemaster,
      people: [
        {
          ...KEIKO,
          crewingTrips: [{ tripId: GAP.tripId, title: GAP.title, meetings: GAP.meetings }],
        },
      ],
    });
    expect(aboard?.viewerMayRequest).toBe(false);
    expect(aboard?.viewerAskWontClose).toBe(true);

    // And an instructor in either of those two states is told nothing: the
    // line is about the reader who cannot close it.
    expect(
      place({
        viewer: { ...divemaster, holdsInstructorRole: true },
        requests: [askOn()],
      })?.viewerAskWontClose,
    ).toBe(false);
  });

  /**
   * The other half: the person who can actually close the gap. The
   * owner or manager working the queue saw "{person} asked" and two buttons,
   * approved, and read "Approved, and they're on the crew" about a session
   * still over ratio. `inWaterRole` rides on the request so the same sentence
   * can sit beside Approve.
   */
  it("says beside a pending ask whether approving it would close the gap", () => {
    const place = (gap: StaffGapCode, request: CrewAssignmentRequest) =>
      staffWeek({
        people: [KEIKO],
        gaps: [{ ...GAP, gap }],
        weekStart: MONDAY,
        timeZone: TZ,
        today: THURSDAY,
        now: BEFORE,
        requests: [request],
      }).gapDays.flatMap((day) => day.gaps)[0]?.requests[0]?.askWontClose;

    expect(place("over_intro_ratio", askOn())).toBe(true);
    // Somebody who does close it.
    expect(place("over_intro_ratio", askOn({ inWaterRole: "instructor" }))).toBe(false);
    // The entry-level cap, which a certified assistant does raise.
    expect(place("over_ratio", askOn())).toBe(false);
    // Past the entry-level ceiling, where only an instructor adds a seat.
    expect(place("over_ratio_instructor", askOn())).toBe(true);
    expect(place("over_ratio_instructor", askOn({ inWaterRole: "instructor" }))).toBe(false);
    // An answered request is history; the gap chip above it already says the
    // session is still short.
    expect(place("over_intro_ratio", askOn({ state: "approved" }))).toBe(false);
  });

  it("gives an approval somebody's place only when the asker can do that job", () => {
    const captain = {
      personId: "rae",
      fullName: "Rae Cole",
      tripRole: "captain" as const,
      shopRoles: ["captain"],
    };
    const guide = {
      personId: "kit",
      fullName: "Kit Ono",
      tripRole: "divemaster" as const,
      shopRoles: ["divemaster"],
    };
    const place = (
      gap: StaffGapCode,
      roles: string[],
      inWaterRole: CrewAssignmentRequest["inWaterRole"],
    ) => {
      const ask = askOn({ inWaterRole });
      return staffWeek({
        people: [{ ...KEIKO, personId: ask.personId, roles }],
        gaps: [{ ...GAP, gap, cover: [captain, guide] }],
        weekStart: MONDAY,
        timeZone: TZ,
        today: THURSDAY,
        now: BEFORE,
        requests: [ask],
      }).gapDays.flatMap((day) => day.gaps)[0]?.requests[0]?.takesPlaceOf?.personId;
    };
    expect(place("cover_needed", ["captain"], "none")).toBe("rae");
    expect(place("cover_needed", ["divemaster"], "certified_assistant")).toBe("kit");
    expect(place("no_instructor", ["captain"], "none")).toBe("rae");
    expect(place("no_instructor", ["instructor", "captain"], "instructor")).toBeUndefined();
    expect(place("cover_needed", ["staff"], "none")).toBeUndefined();
  });
});
