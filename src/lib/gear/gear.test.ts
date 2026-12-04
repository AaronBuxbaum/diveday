import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type CalendarDate, shiftCalendarDateMonths } from "@/lib/time/calendar-date";
import {
  benchReturnConcerns,
  GEAR_KIND_ORDER,
  GEAR_SERVICE_DUE_SOON_DAYS,
  GEAR_SERVICE_DUE_SOON_DIVES,
  GEAR_SERVICE_KINDS_FOR,
  type GearRegisterGroupName,
  type GearServiceClock,
  type GearServiceKind,
  gearAssignmentNeeds,
  gearKindIsLifeSupport,
  gearKindIsOnePerDiver,
  gearKindRank,
  gearRegisterGroup,
  gearServiceIsDue,
  gearServiceState,
  groupUnitsForSize,
  o2CleanStanding,
  parseWetsuitThicknessMm,
  pickDisplayReservation,
  rankUnitsForSize,
  reservationPhase,
  serviceConcernClearingKinds,
  serviceConcernStillOpen,
  tripReservationWindow,
} from "./gear";

describe("gear kind coverage", () => {
  it("ranks and assigns service clocks to every register category", () => {
    expect(new Set(GEAR_KIND_ORDER).size).toBe(GEAR_KIND_ORDER.length);
    for (const kind of GEAR_KIND_ORDER) {
      expect(gearKindRank(kind)).toBeGreaterThanOrEqual(0);
      expect(GEAR_SERVICE_KINDS_FOR[kind].length).toBeGreaterThan(0);
    }
    expect(GEAR_KIND_ORDER[GEAR_KIND_ORDER.length - 1]).toBe("other");
    expect(GEAR_SERVICE_KINDS_FOR.drysuit).toEqual(["note"]);
    expect(GEAR_SERVICE_KINDS_FOR.torch).toEqual(["service", "note"]);
    expect(GEAR_SERVICE_KINDS_FOR.dpv).toEqual(["service", "note"]);
    expect(GEAR_SERVICE_KINDS_FOR.nitrox_analyzer).toEqual(["service", "note"]);
    // The boat's safety kit (roadmap N-08): the O2 kit's cylinder runs a
    // tank's two compliance clocks beside the regulator's service, an AED its
    // two printed dates, and a consumable the one date on its packet.
    expect(GEAR_SERVICE_KINDS_FOR.o2_kit).toEqual([
      "service",
      "hydro_test",
      "visual_inspection",
      "note",
    ]);
    expect(GEAR_SERVICE_KINDS_FOR.aed).toEqual([
      "aed_pads",
      "aed_battery",
      "visual_inspection",
      "note",
    ]);
    expect(GEAR_SERVICE_KINDS_FOR.first_aid_kit).toEqual(["expiry", "visual_inspection", "note"]);
    expect(GEAR_SERVICE_KINDS_FOR.flares).toEqual(["expiry", "note"]);
  });

  it("reserves only the independently selected mask or fins", () => {
    expect(gearAssignmentNeeds({ kind: "fins", size: "M" })).toEqual([{ kind: "fins", size: "M" }]);
    expect(gearAssignmentNeeds({ kind: "mask", size: null })).toEqual([
      { kind: "mask", size: null },
    ]);
  });
});

describe("shiftCalendarDateMonths", () => {
  it("adds whole months", () => {
    expect(shiftCalendarDateMonths("2026-03-15", 12)).toBe("2027-03-15");
    expect(shiftCalendarDateMonths("2026-03-15", 60)).toBe("2031-03-15");
  });

  it("clamps to the destination month's last day instead of rolling over", () => {
    expect(shiftCalendarDateMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(shiftCalendarDateMonths("2024-01-31", 1)).toBe("2024-02-29");
    expect(shiftCalendarDateMonths("2026-08-31", 3)).toBe("2026-11-30");
  });

  it("rolls years over", () => {
    expect(shiftCalendarDateMonths("2026-11-20", 3)).toBe("2027-02-20");
  });
});

describe("gearServiceState", () => {
  const today = "2026-08-20";

  it("has no clock when nothing carries a deadline", () => {
    expect(gearServiceState([], today)).toEqual({ state: "no_clock" });
    expect(
      gearServiceState([{ kind: "note", servicedOn: "2026-08-01", nextDueOn: null }], today),
    ).toEqual({ state: "no_clock" });
  });

  it("is ok while the earliest deadline sits beyond the due-soon window", () => {
    expect(
      gearServiceState(
        [{ kind: "service", servicedOn: "2026-08-01", nextDueOn: "2027-08-01" }],
        today,
      ),
    ).toEqual({ state: "ok", kind: "service", nextDueOn: "2027-08-01" });
  });

  it("reads due soon inside the window, with days left", () => {
    const state = gearServiceState(
      [{ kind: "visual_inspection", servicedOn: "2025-09-01", nextDueOn: "2026-09-01" }],
      today,
    );
    expect(state).toEqual({
      state: "due_soon",
      kind: "visual_inspection",
      nextDueOn: "2026-09-01",
      daysLeft: 12,
    });
  });

  it("treats the boundary day as due soon, not overdue", () => {
    expect(
      gearServiceState([{ kind: "service", servicedOn: "2025-08-20", nextDueOn: today }], today),
    ).toMatchObject({ state: "due_soon", daysLeft: 0 });
    const edge = gearServiceState(
      [
        {
          kind: "service",
          servicedOn: "2025-08-20",
          nextDueOn: shiftCalendarDateMonths(today, 1) /* 2026-09-20, 31 days out */,
        },
      ],
      today,
    );
    expect(edge.state).toBe("ok");
    expect(GEAR_SERVICE_DUE_SOON_DAYS).toBe(30);
  });

  it("is overdue once the deadline passes, with days overdue", () => {
    expect(
      gearServiceState(
        [{ kind: "hydro_test", servicedOn: "2021-08-01", nextDueOn: "2026-08-01" }],
        today,
      ),
    ).toEqual({ state: "overdue", kind: "hydro_test", nextDueOn: "2026-08-01", daysOverdue: 19 });
  });

  it("lets the most urgent of independent clocks win — a lapsed VIP outranks a healthy hydro", () => {
    const state = gearServiceState(
      [
        { kind: "hydro_test", servicedOn: "2024-01-10", nextDueOn: "2029-01-10" },
        { kind: "visual_inspection", servicedOn: "2025-06-01", nextDueOn: "2026-06-01" },
      ],
      today,
    );
    expect(state).toMatchObject({ state: "overdue", kind: "visual_inspection" });
  });

  // "24 months or 100 dives, whichever comes first" is what manufacturers
  // publish, and a rental unit in season reaches the second number long before
  // the first.
  it("lets the dive clock run out first, on a date that is nowhere near due", () => {
    expect(
      gearServiceState(
        [
          {
            kind: "service",
            servicedOn: "2026-06-01",
            nextDueOn: "2028-06-01",
            nextDueDives: 100,
            divesSince: 104,
          },
        ],
        today,
      ),
    ).toMatchObject({
      state: "overdue",
      kind: "service",
      dives: { since: 104, due: 100 },
    });
  });

  it("reads due soon inside the last ten dives of the interval", () => {
    expect(
      gearServiceState(
        [
          {
            kind: "service",
            servicedOn: "2026-06-01",
            nextDueOn: "2028-06-01",
            nextDueDives: 100,
            divesSince: 91,
          },
        ],
        today,
      ),
    ).toMatchObject({ state: "due_soon", dives: { since: 91, due: 100 } });
    expect(GEAR_SERVICE_DUE_SOON_DIVES).toBe(10);
    // One dive earlier is still ok — the window is a window, not a slope.
    expect(
      gearServiceState(
        [
          {
            kind: "service",
            servicedOn: "2026-06-01",
            nextDueOn: "2028-06-01",
            nextDueDives: 100,
            divesSince: 89,
          },
        ],
        today,
      ),
    ).toMatchObject({ state: "ok" });
  });

  // The dive clock escalates and never relaxes: a unit well under its dive
  // count is not thereby fine, because its date can still have passed.
  it("keeps a passed date overdue even on a unit that has barely been dived", () => {
    expect(
      gearServiceState(
        [
          {
            kind: "service",
            servicedOn: "2025-06-01",
            nextDueOn: "2026-06-01",
            nextDueDives: 100,
            divesSince: 3,
          },
        ],
        today,
      ),
    ).toMatchObject({ state: "overdue", daysOverdue: 80 });
  });

  it("ignores a dive interval on a unit whose dives were never counted", () => {
    expect(
      gearServiceState(
        [
          {
            kind: "service",
            servicedOn: "2026-06-01",
            nextDueOn: "2028-06-01",
            nextDueDives: 100,
            divesSince: null,
          },
        ],
        today,
      ),
    ).toEqual({ state: "ok", kind: "service", nextDueOn: "2028-06-01" });
  });
});

describe("tripReservationWindow", () => {
  it("spans the departure's shop-local days", () => {
    // 6:00–13:00 local in Miami (UTC-4 in July) — one calendar day.
    const window = tripReservationWindow(
      {
        startsAt: new Date("2026-07-21T10:00:00.000Z"),
        endsAt: new Date("2026-07-21T17:00:00.000Z"),
      },
      "America/New_York",
    );
    expect(window).toEqual({ from: "2026-07-21", until: "2026-07-21" });
  });

  it("holds a multi-day course's kit for the whole run", () => {
    const window = tripReservationWindow(
      {
        startsAt: new Date("2026-07-21T12:00:00.000Z"),
        endsAt: new Date("2026-07-23T20:00:00.000Z"),
      },
      "America/New_York",
    );
    expect(window).toEqual({ from: "2026-07-21", until: "2026-07-23" });
  });

  it("reads the day in the shop's zone, not the server's", () => {
    // 20:00 UTC is already the 22nd in Tokyo.
    const window = tripReservationWindow(
      {
        startsAt: new Date("2026-07-21T20:00:00.000Z"),
        endsAt: new Date("2026-07-21T23:00:00.000Z"),
      },
      "Asia/Tokyo",
    );
    expect(window).toEqual({ from: "2026-07-22", until: "2026-07-22" });
  });

  it("never inverts a window when the rows disagree", () => {
    const window = tripReservationWindow(
      {
        startsAt: new Date("2026-07-21T10:00:00.000Z"),
        endsAt: new Date("2026-07-20T10:00:00.000Z"),
      },
      "America/New_York",
    );
    expect(window.until >= window.from).toBe(true);
  });
});

describe("reservationPhase", () => {
  const today = "2026-08-20";
  const base = { checkedOutAt: null, returnedAt: null };

  it("walks reserved → out → returned", () => {
    expect(reservationPhase({ ...base, reservedUntil: "2026-08-25" }, today)).toBe("reserved");
    expect(
      reservationPhase(
        { ...base, checkedOutAt: new Date("2026-08-20T14:00:00Z"), reservedUntil: "2026-08-25" },
        today,
      ),
    ).toBe("out");
    expect(
      reservationPhase(
        { ...base, returnedAt: new Date("2026-08-20T18:00:00Z"), reservedUntil: "2026-08-25" },
        today,
      ),
    ).toBe("returned");
  });

  it("reads due back today on the window's last day", () => {
    expect(reservationPhase({ ...base, reservedUntil: today }, today)).toBe("due_back_today");
  });

  it("splits a lapsed window on the handover stamp: out means overdue, on the wall means never picked up", () => {
    expect(
      reservationPhase(
        { ...base, checkedOutAt: new Date("2026-08-15T14:00:00Z"), reservedUntil: "2026-08-19" },
        today,
      ),
    ).toBe("overdue");
    expect(reservationPhase({ ...base, reservedUntil: "2026-08-19" }, today)).toBe(
      "never_picked_up",
    );
  });

  it("a returned reservation is settled whatever its dates say", () => {
    expect(
      reservationPhase(
        { ...base, returnedAt: new Date("2026-08-20T09:00:00Z"), reservedUntil: "2026-08-01" },
        today,
      ),
    ).toBe("returned");
  });
});

/**
 * **The pin the roadmap names for slice 9d** (ADR 20260827-the-shops-shelves):
 * a unit appears in exactly one of the register's three groups. The phase
 * table in that canvas's SPEC is this test — every phase, plus the one
 * distinction the phase vocabulary does not carry on its own (whether a
 * `reserved` window has begun yet).
 */
describe("gearRegisterGroup", () => {
  const today = "2026-08-20";
  const base = { reservedFrom: "2026-08-18", checkedOutAt: null, returnedAt: null };
  const handedOver = new Date("2026-08-18T13:00:00Z");

  it("files every phase in exactly one group", () => {
    const cases: Array<[GearRegisterGroupName, Parameters<typeof gearRegisterGroup>[0]]> = [
      // Out: with a diver, or waiting on the desk to hand it over today.
      ["out", { ...base, reservedUntil: "2026-08-25", checkedOutAt: handedOver }],
      ["out", { ...base, reservedUntil: today, checkedOutAt: handedOver }],
      ["out", { ...base, reservedUntil: today }],
      ["out", { ...base, reservedUntil: "2026-08-25" }],
      // Overdue: a lapsed window still open — both of the ways it can lapse.
      ["overdue", { ...base, reservedUntil: "2026-08-19", checkedOutAt: handedOver }],
      ["overdue", { ...base, reservedUntil: "2026-08-19" }],
      // On the wall: nothing claimed, or a claim that is already settled.
      ["onWall", null],
      ["onWall", { ...base, reservedUntil: "2026-08-19", returnedAt: handedOver }],
    ];
    for (const [group, reservation] of cases) {
      expect(gearRegisterGroup(reservation, today)).toBe(group);
    }
  });

  it("keeps a window that has not begun on the wall, and moves it out the day it opens", () => {
    const upcoming = {
      reservedFrom: "2026-08-29",
      reservedUntil: "2026-08-30",
      checkedOutAt: null,
      returnedAt: null,
    };
    expect(gearRegisterGroup(upcoming, today)).toBe("onWall");
    expect(gearRegisterGroup(upcoming, "2026-08-29")).toBe("out");
  });

  it("files a never-collected lapsed window under overdue, keeping its own word", () => {
    const lapsed = { ...base, reservedUntil: "2026-08-19" };
    // The word and the act still split on the handover stamp; the group does not.
    expect(reservationPhase(lapsed, today)).toBe("never_picked_up");
    expect(gearRegisterGroup(lapsed, today)).toBe("overdue");
  });
});

/**
 * **The glossary owes the register's vocabulary a definition** — AGENTS.md's
 * "New domain concept → glossary" hard rule, and the one case it most obviously
 * names: slice 9d files both lapsed phases under a heading that says
 * **Overdue**, which is deliberately wider than the phase word the unit page's
 * badge and Today's rows still use in its narrow sense. Two live meanings of
 * one word need the shared definition to say so, or a manager reads
 * "Overdue — 3" as three units in divers' hands when two are hanging on the
 * shop's own wall — a phone call, or a loss note, about kit the shop is
 * standing next to.
 *
 * A text scan, in the spirit of `scripts/check-instant.mjs`: it cannot
 * judge prose, and it is not trying to. It fails when the entry is missing
 * altogether or has been rewritten past the one distinction it exists to carry
 * — which is exactly the change that would go unnoticed.
 */
describe("the glossary's register-group entry", () => {
  it("defines all three groups and says the Overdue group takes both lapsed phases", async () => {
    const glossary = await readFile(
      path.join(process.cwd(), "docs/product/glossary/rental-fit-and-prep.md"),
      "utf8",
    );
    const entry = glossary
      .split(/^- \*\*/m)
      .find((block) => block.startsWith("Gear register groups**"));
    expect(
      entry,
      "docs/product/glossary/rental-fit-and-prep.md has no **Gear register groups** entry",
    ).toBeDefined();
    const text = entry ?? "";
    for (const group of ["**Out**", "**Overdue**", "**On the wall**"]) {
      expect(text).toContain(group);
    }
    // The widening itself, and the words the rows keep underneath it.
    expect(text).toMatch(/Overdue group takes both lapsed phases/);
    expect(text).toContain("**Never picked up**");
  });

  it("sends a reader of the narrow phase words on to the group that widens them", async () => {
    const glossary = await readFile(
      path.join(process.cwd(), "docs/product/glossary/rental-fit-and-prep.md"),
      "utf8",
    );
    const reservation = glossary
      .split(/^- \*\*/m)
      .find((block) => block.startsWith("Gear reservation**"));
    expect(reservation).toContain("gear register groups");
  });
});

/**
 * The register says "this unit wants the bench" in two places — the row's
 * service sentence and the Service-due view's list — and this predicate is
 * both of them, so they cannot become two different sets (`serviceFact` in
 * `GearRegisterLedger.tsx`, `listGearServiceDueRows` in `src/db/gear/gear.ts`).
 */
describe("gearServiceIsDue", () => {
  const working = { status: "in_service" } as const;

  it("speaks for a unit already off the wall, whatever its clocks say", () => {
    expect(gearServiceIsDue({ status: "needs_service" }, { state: "no_clock" })).toBe(true);
    expect(
      gearServiceIsDue(
        { status: "needs_service" },
        { state: "ok", kind: "service", nextDueOn: "2027-01-01" },
      ),
    ).toBe(true);
  });

  it("speaks for a clock that has run out or is running out", () => {
    expect(
      gearServiceIsDue(working, {
        state: "overdue",
        kind: "visual_inspection",
        nextDueOn: "2026-07-01",
        daysOverdue: 50,
      }),
    ).toBe(true);
    expect(
      gearServiceIsDue(working, {
        state: "due_soon",
        kind: "visual_inspection",
        nextDueOn: "2026-09-10",
        daysLeft: 21,
      }),
    ).toBe(true);
  });

  it("stays silent for a working unit whose clocks are in date", () => {
    expect(gearServiceIsDue(working, { state: "no_clock" })).toBe(false);
    expect(
      gearServiceIsDue(working, { state: "ok", kind: "service", nextDueOn: "2027-08-01" }),
    ).toBe(false);
  });

  /**
   * The month is the register's, not Today's. `gearServiceState` has already
   * spent `GEAR_SERVICE_DUE_SOON_DAYS` deciding what "due soon" means, and a
   * tank three weeks from its visual inspection is the case the whole view
   * exists for — Today's six-day queue never mentions it.
   */
  it("carries the whole due-soon window the register plans over", () => {
    expect(GEAR_SERVICE_DUE_SOON_DAYS).toBe(30);
    expect(
      gearServiceIsDue(working, {
        state: "due_soon",
        kind: "hydro_test",
        nextDueOn: "2026-09-18",
        daysLeft: GEAR_SERVICE_DUE_SOON_DAYS,
      }),
    ).toBe(true);
  });
});

describe("rankUnitsForSize", () => {
  const units = [
    { label: "BCD #3", size: "L" },
    { label: "BCD #1", size: "M" },
    { label: "BCD #2", size: "m" },
    { label: "BCD #4", size: null },
  ];

  it("puts exact size matches first, case-insensitively, then unsized, then the rest", () => {
    expect(rankUnitsForSize(units, "M").map((unit) => unit.label)).toEqual([
      "BCD #1",
      "BCD #2",
      "BCD #4",
      "BCD #3",
    ]);
  });

  it("with no wanted size, unsized units lead and the rest stay alphabetical", () => {
    expect(rankUnitsForSize(units, null).map((unit) => unit.label)).toEqual([
      "BCD #4",
      "BCD #1",
      "BCD #2",
      "BCD #3",
    ]);
  });

  it("never mutates its input", () => {
    const before = [...units];
    rankUnitsForSize(units, "M");
    expect(units).toEqual(before);
  });
});

describe("groupUnitsForSize", () => {
  const units = [
    { label: "BCD #3", size: "L" },
    { label: "BCD #1", size: "M" },
    { label: "BCD #2", size: "m" },
    { label: "BCD #4", size: null },
  ];

  it("cuts the ranked list where the exact matches stop", () => {
    // The boundary a flat ranked list could only imply: at a counter, reading
    // down sixteen free BCDs, "L" and "M" are one character apart.
    const { exact, rest } = groupUnitsForSize(units, "M");
    expect(exact.map((unit) => unit.label)).toEqual(["BCD #1", "BCD #2"]);
    expect(rest.map((unit) => unit.label)).toEqual(["BCD #4", "BCD #3"]);
  });

  it("holds no exact band when nothing was asked for", () => {
    // Nothing to match, so nothing can match it — every free unit is equally a
    // candidate, and saying otherwise would invent a fit nobody stated.
    const { exact, rest } = groupUnitsForSize(units, null);
    expect(exact).toEqual([]);
    expect(rest.map((unit) => unit.label)).toEqual(["BCD #4", "BCD #1", "BCD #2", "BCD #3"]);
  });

  it("holds no exact band when the size asked for is free in no unit", () => {
    const { exact, rest } = groupUnitsForSize(units, "XS");
    expect(exact).toEqual([]);
    expect(rest).toHaveLength(units.length);
  });

  it("loses nothing between the two bands, and never mutates its input", () => {
    const before = [...units];
    const { exact, rest } = groupUnitsForSize(units, "l");
    expect(exact.length + rest.length).toBe(units.length);
    expect(units).toEqual(before);
  });
});

describe("pickDisplayReservation", () => {
  const today = "2026-08-20";
  const open = (from: string, until: string) => ({
    reservedFrom: from,
    reservedUntil: until,
    returnedAt: null as Date | null,
  });

  it("returns null when every reservation is settled", () => {
    expect(pickDisplayReservation([], today)).toBeNull();
    expect(
      pickDisplayReservation(
        [{ ...open("2026-08-01", "2026-08-02"), returnedAt: new Date("2026-08-02T21:00:00Z") }],
        today,
      ),
    ).toBeNull();
  });

  it("an overdue window outranks the one covering today", () => {
    const overdue = open("2026-08-10", "2026-08-15");
    const current = open("2026-08-20", "2026-08-21");
    expect(pickDisplayReservation([current, overdue], today)).toBe(overdue);
  });

  it("the window covering today outranks a future one", () => {
    const current = open("2026-08-19", "2026-08-21");
    const future = open("2026-09-01", "2026-09-02");
    expect(pickDisplayReservation([future, current], today)).toBe(current);
  });

  it("otherwise the nearest upcoming window wins", () => {
    const later = open("2026-09-10", "2026-09-11");
    const sooner = open("2026-08-25", "2026-08-26");
    expect(pickDisplayReservation([later, sooner], today)).toBe(sooner);
  });
});

describe("gearKindRank", () => {
  it("keeps the prep list's order for shared kinds and appends the register-only ones", () => {
    expect(gearKindRank("bcd")).toBeLessThan(gearKindRank("regulator"));
    expect(gearKindRank("gopro")).toBeLessThan(gearKindRank("tank"));
    expect(gearKindRank("tank")).toBeLessThan(gearKindRank("other"));
  });
});

/**
 * **What answers a service concern** (second dive-domain review of the Gear
 * tab's proposals): the kind's own care, written after the unit came home.
 */
describe("serviceConcernStillOpen", () => {
  const returnedAt = new Date("2026-07-21T22:00:00.000Z");
  const flaggedReturn = { outcome: "service_concern", returnedOn: "2026-07-21", returnedAt };
  const event = (kind: GearServiceKind, servicedOn: string, createdAt = returnedAt) => ({
    kind,
    servicedOn,
    createdAt,
  });

  it("is closed when the last return said nothing was wrong", () => {
    expect(
      serviceConcernStillOpen("regulator", { ...flaggedReturn, outcome: "all_good" }, []),
    ).toBe(false);
    expect(serviceConcernStillOpen("regulator", null, [])).toBe(false);
  });

  it("clears on a service dated a later day, whenever it was written", () => {
    const early = new Date("2026-07-20T09:00:00.000Z");
    expect(
      serviceConcernStillOpen("regulator", flaggedReturn, [event("service", "2026-07-22", early)]),
    ).toBe(false);
  });

  it("stays open on a same-day service written before the return", () => {
    const morning = new Date("2026-07-21T14:00:00.000Z");
    expect(
      serviceConcernStillOpen("regulator", flaggedReturn, [
        event("service", "2026-07-21", morning),
      ]),
    ).toBe(true);
  });

  it("clears on a same-day service written at or after the return", () => {
    expect(
      serviceConcernStillOpen("regulator", flaggedReturn, [event("service", "2026-07-21")]),
    ).toBe(false);
    const later = new Date("2026-07-21T23:30:00.000Z");
    expect(
      serviceConcernStillOpen("regulator", flaggedReturn, [event("service", "2026-07-21", later)]),
    ).toBe(false);
  });

  it("stays open on a service dated before the return", () => {
    expect(
      serviceConcernStillOpen("regulator", flaggedReturn, [event("service", "2026-07-20")]),
    ).toBe(true);
  });

  it("never clears a kind that gets a service on a note", () => {
    expect(serviceConcernStillOpen("bcd", flaggedReturn, [event("note", "2026-07-22")])).toBe(true);
  });

  it("never clears a tank on a note, only on one of its own checks", () => {
    expect(serviceConcernStillOpen("tank", flaggedReturn, [event("note", "2026-07-22")])).toBe(
      true,
    );
    for (const check of ["visual_inspection", "hydro_test", "o2_clean"] as const) {
      expect(serviceConcernStillOpen("tank", flaggedReturn, [event(check, "2026-07-22")])).toBe(
        false,
      );
    }
  });

  it("clears a soft good on a dated note, the only record it ever gets", () => {
    expect(serviceConcernStillOpen("wetsuit", flaggedReturn, [event("note", "2026-07-22")])).toBe(
      false,
    );
  });
});

describe("serviceConcernClearingKinds", () => {
  it("names the service, the tank checks, or the note, never a note beside real care", () => {
    expect(serviceConcernClearingKinds("regulator")).toEqual(["service"]);
    expect(serviceConcernClearingKinds("tank")).toEqual([
      "visual_inspection",
      "hydro_test",
      "o2_clean",
    ]);
    expect(serviceConcernClearingKinds("wetsuit")).toEqual(["note"]);
  });

  it("lets a note clear only a kind whose form offers nothing else", () => {
    for (const [kind, offered] of Object.entries(GEAR_SERVICE_KINDS_FOR)) {
      const clearing = serviceConcernClearingKinds(kind as keyof typeof GEAR_SERVICE_KINDS_FOR);
      expect(clearing.includes("note")).toBe(
        offered.every((offeredKind) => offeredKind === "note"),
      );
    }
  });
});

/**
 * **One per diver, and which units keep a diver breathing** (dive-domain
 * review of issue #2215). A diver wears one BCD, one wetsuit, one pair of
 * fins; a diver doing two tanks takes two tanks, so the one-per-kind screen
 * covers only what the rental fit sizes. A hand-picked life-support unit with
 * a lapsed clock or an open concern asks "Assign anyway" first.
 */
describe("gear kinds a diver takes one of", () => {
  it("covers every register kind the rental fit reaches, and nothing else", () => {
    for (const kind of ["bcd", "regulator", "wetsuit", "mask", "fins", "dive_computer"] as const) {
      expect(gearKindIsOnePerDiver(kind)).toBe(true);
    }
    for (const kind of ["tank", "nitrox_analyzer", "o2_kit", "dpv", "other"] as const) {
      expect(gearKindIsOnePerDiver(kind)).toBe(false);
    }
  });

  it("names the BCD, regulator and computer as life support, and not a wetsuit", () => {
    expect(gearKindIsLifeSupport("bcd")).toBe(true);
    expect(gearKindIsLifeSupport("regulator")).toBe(true);
    expect(gearKindIsLifeSupport("dive_computer")).toBe(true);
    expect(gearKindIsLifeSupport("wetsuit")).toBe(false);
    expect(gearKindIsLifeSupport("tank")).toBe(false);
  });
});

/**
 * Issue #2540: a concern raised at a return on a unit already on the bench
 * never overwrites the technician's note, so the unit's status card says it
 * on its own line instead of the concern living only in the rental history.
 */
describe("benchReturnConcerns", () => {
  const TZ = "America/New_York";
  const concern = (note: string | null, returnedAt: string, outcome = "service_concern") => ({
    returnOutcome: outcome as "service_concern" | "all_good" | "fit_adjusted",
    returnNote: note,
    returnedAt: new Date(returnedAt),
  });
  const bench = { status: "needs_service" as const, serviceNote: "Inflator sticks" };

  it("names a concern returned while the unit is on the bench, newest first", () => {
    expect(
      benchReturnConcerns(
        bench,
        [
          concern("Second stage free-flows", "2026-10-09T15:00:00Z"),
          concern("Hose cracked", "2026-10-10T15:00:00Z"),
        ],
        [],
        TZ,
      ),
    ).toEqual([
      { note: "Hose cracked", returnedOn: "2026-10-10" },
      { note: "Second stage free-flows", returnedOn: "2026-10-09" },
    ]);
  });

  it("leaves out the concern that is already the unit's service note, and returns with none", () => {
    expect(
      benchReturnConcerns(
        bench,
        [
          concern("Inflator sticks", "2026-10-09T15:00:00Z"),
          concern("  ", "2026-10-09T15:00:00Z"),
          concern("Came back wet", "2026-10-09T15:00:00Z", "all_good"),
        ],
        [],
        TZ,
      ),
    ).toEqual([]);
  });

  it("forgets concerns the last service already answered", () => {
    expect(
      benchReturnConcerns(
        bench,
        [concern("Hose cracked", "2026-09-01T15:00:00Z")],
        [
          {
            servicedOn: "2026-09-05",
            kind: "service",
            createdAt: new Date("2026-09-05T14:00:00Z"),
          },
        ],
        TZ,
      ),
    ).toEqual([]);
  });

  it("keeps a concern a later condition note did not answer", () => {
    expect(
      benchReturnConcerns(
        bench,
        [concern("Hose cracked", "2026-09-01T15:00:00Z")],
        [{ servicedOn: "2026-09-05", kind: "note", createdAt: new Date("2026-09-05T14:00:00Z") }],
        TZ,
      ),
    ).toEqual([{ note: "Hose cracked", returnedOn: "2026-09-01" }]);
  });

  it("on the day of the return, weighs the service against the moment it came home", () => {
    const returned = [concern("Hose cracked", "2026-09-05T18:00:00Z")];
    const servicedAt = (at: string) => [
      { servicedOn: "2026-09-05", kind: "service" as const, createdAt: new Date(at) },
    ];
    // Serviced that morning, before the evening return: still open.
    expect(benchReturnConcerns(bench, returned, servicedAt("2026-09-05T13:00:00Z"), TZ)).toEqual([
      { note: "Hose cracked", returnedOn: "2026-09-05" },
    ]);
    // Serviced after it came home the same evening: answered.
    expect(benchReturnConcerns(bench, returned, servicedAt("2026-09-05T20:00:00Z"), TZ)).toEqual(
      [],
    );
  });

  it("says nothing for a unit on the wall", () => {
    expect(
      benchReturnConcerns(
        { status: "in_service", serviceNote: null },
        [concern("Hose cracked", "2026-10-10T15:00:00Z")],
        [],
        TZ,
      ),
    ).toEqual([]);
  });
});

describe("parseWetsuitThicknessMm", () => {
  it("takes whole millimetres in range and refuses everything else as not said", () => {
    expect(parseWetsuitThicknessMm("5")).toBe(5);
    expect(parseWetsuitThicknessMm(" 7 ")).toBe(7);
    expect(parseWetsuitThicknessMm("1")).toBe(1);
    expect(parseWetsuitThicknessMm("10")).toBe(10);
    for (const bad of ["", "0", "11", "3.5", "-3", "5mm", "abc"]) {
      expect(parseWetsuitThicknessMm(bad)).toBeNull();
    }
    expect(parseWetsuitThicknessMm(5)).toBeNull();
  });
});

describe("o2CleanStanding (issue #2719)", () => {
  const today = "2026-10-24" as CalendarDate;
  const clean = (servicedOn: string, nextDueOn: string | null): GearServiceClock => ({
    kind: "o2_clean",
    servicedOn: servicedOn as CalendarDate,
    nextDueOn: nextDueOn as CalendarDate | null,
  });

  it("is never with no O2-clean record at all, whatever else the tank holds", () => {
    expect(o2CleanStanding([], today)).toBe("never");
    expect(
      o2CleanStanding(
        [{ kind: "hydro_test", servicedOn: "2026-01-01" as CalendarDate, nextDueOn: null }],
        today,
      ),
    ).toBe("never");
  });

  it("is current through its due day and lapsed the day after", () => {
    expect(o2CleanStanding([clean("2025-10-24", "2026-10-24")], today)).toBe("current");
    expect(o2CleanStanding([clean("2025-10-23", "2026-10-23")], today)).toBe("lapsed");
  });

  it("reads a record with no due date on the conventional twelve months", () => {
    expect(o2CleanStanding([clean("2025-11-01", null)], today)).toBe("current");
    expect(o2CleanStanding([clean("2025-10-01", null)], today)).toBe("lapsed");
  });
});
