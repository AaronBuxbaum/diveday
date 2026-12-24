// @vitest-environment jsdom
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ledgerRowBoxClass, ledgerRowRoomClass } from "@/components/ui/ledger";
import type { WeekGap, WeekPerson } from "@/features/crew-and-boats/staffing-week/rules";
import { staffTranslator } from "@/i18n/staff-messages";
import type { CrewAssignmentRequest } from "@/lib/crew-and-boats/crew-requests";
import { rendersFlush } from "@/test/button-flush";
import { instance } from "@/test/narrow";
import { weekTailRowClass } from "./StaffingWeek";
import { KEIKO, renderWeek, THURSDAY, WORDS } from "./staffing-week-test-fixtures";

const staff = staffTranslator("en-US");

afterEach(cleanup);

/** Slice 9e of ADR 20260827-the-shops-shelves, pinned as rules rather than pixels. */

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

describe("StaffingWeek", () => {
  it("associates week data with weekday columns and person rows", () => {
    const { container } = renderWeek({ gaps: [GAP] });
    const table = container.querySelector("table");
    if (!table) throw new Error("the desktop week must be a table");
    const columns = within(table).getAllByRole("columnheader");
    expect(columns).toHaveLength(8);
    for (const column of columns) expect(column).toHaveAttribute("scope", "col");
    const rows = within(table).getAllByRole("rowheader");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(staff("staffing.week.needsCrew"));
    expect(rows[1]).toHaveTextContent(KEIKO.name);
    for (const row of rows) expect(row).toHaveAttribute("scope", "row");
  });

  it("renders a crew gap with its word and its act, in the day it sails", () => {
    renderWeek({ gaps: [GAP] });

    // The word, not the hue: every colour-carried state also carries one.
    expect(
      screen.getAllByText(staff("today.actionKind.uncrewed_departure")).length,
    ).toBeGreaterThan(0);
    // And the act, named for the departure it belongs to, pointing at that
    // trip's crew section rather than at a nav tab.
    for (const link of screen.getAllByRole("link", { name: "Assign crew to Spiegel Grove" })) {
      expect(link).toHaveAttribute("href", "/shop/blue-mantis/trips/trip-gap?view=edit#crew");
    }
    // Thursday, in the shop's zone — not the 5:00 PM the host would read.
    expect(screen.getAllByText("1:00 PM").length).toBeGreaterThan(0);
  });

  it("says a lapsed rating is why a crewed departure is short, and only then", () => {
    renderWeek({ gaps: [{ ...GAP, gap: "uncrewed_course", ratingLapsed: true }] });
    expect(screen.getAllByText(staff("staffing.week.ratingLapsed")).length).toBeGreaterThan(0);
    cleanup();

    renderWeek({ gaps: [{ ...GAP, gap: "uncrewed_course" }] });
    expect(screen.queryByText(staff("staffing.week.ratingLapsed"))).toBeNull();
  });

  it("does not describe an assigned instructor as absent when the rating is unverified", () => {
    renderWeek({ gaps: [{ ...GAP, gap: "uncrewed_course", ratingUnverified: true }] });
    expect(
      screen.getAllByText(staff("today.actionKind.crewRatingUnverified")).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText(staff("today.actionKind.uncrewed_course"))).toBeNull();
  });

  it("says nothing about crew when every departure has some", () => {
    const { container } = renderWeek();

    // The gap row is absent rather than empty: seven blank cells under
    // "Needs crew" is the page saying nothing at the volume of something.
    expect(
      within(instance(container.querySelector("table"), HTMLElement)).queryByText(
        staff("staffing.week.needsCrew"),
      ),
    ).toBeNull();
    expect(screen.queryByRole("link", { name: /^Assign crew to/ })).toBeNull();
  });

  it("renders a shift in the shop's own zone, under the day it starts in", () => {
    renderWeek();

    // 10:30 UTC is 6:30 AM in Key Largo.
    expect(screen.getAllByText("6:30 AM – 12:00 PM").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Dock").length).toBeGreaterThan(0);
  });

  it("gives a manager the shift's one act and everyone else none", () => {
    const managed = renderWeek({ canManage: true });
    expect(screen.getAllByRole("button", { name: "Remove" }).length).toBeGreaterThan(0);
    managed.unmount();

    renderWeek({ canManage: false });
    // A control that refuses is worse than a control that is not there.
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    // The week itself is still readable — the crew needs to see who is on.
    expect(screen.getAllByText("6:30 AM – 12:00 PM").length).toBeGreaterThan(0);
  });

  it("puts a crewed departure in its person's day cell, with a door to the boat", () => {
    renderWeek({
      people: [
        {
          ...KEIKO,
          shifts: [],
          crewingTrips: [
            {
              tripId: "trip-7",
              title: "Dawn Two-Tank",
              meetings: [
                {
                  startsAt: new Date("2026-08-27T11:00:00.000Z"),
                  endsAt: new Date("2026-08-27T15:00:00.000Z"),
                },
              ],
            },
          ],
        },
      ],
    });

    // A boat somebody crews with no shift against it is exactly the state the
    // cross-link exists to show; it must not be swallowed by the empty cell.
    const doors = screen.getAllByRole("link", { name: /Dawn Two-Tank/ });
    expect(doors.length).toBeGreaterThan(0);
    for (const door of doors) {
      expect(door).toHaveAttribute("href", "/shop/blue-mantis/trips/trip-7?view=edit#crew");
    }
  });

  /**
   * Tuesday's chip for Monday's 11:30 PM boat must not read "11:30 PM – 3:00 AM" above Tuesday's
   * own dawn boat, as a second night boat.
   */
  it("says the tail of an overnight window ends on its own day and left the day before", () => {
    const night = {
      tripId: "trip-night",
      title: "Night Dive",
      meetings: [
        {
          startsAt: new Date("2026-08-25T03:30:00.000Z"),
          endsAt: new Date("2026-08-25T07:00:00.000Z"),
        },
      ],
    };
    renderWeek({
      dayParam: "2026-08-25",
      people: [{ ...KEIKO, shifts: [], crewingTrips: [night] }],
      gaps: [{ ...night, tripId: "trip-night-gap", gap: "uncrewed_departure" }],
    });

    // Times keep their units whole with a no-break space, hence `\s`.
    const texts = screen
      .getAllByRole("link", { name: /^Crewing:.*Night Dive/ })
      .map((chip) => chip.textContent ?? "");
    const tail = /until\s3:00\sAM · from Monday/;
    const whole = /11:30\sPM\s–\s3:00\sAM/;
    expect(texts.some((text) => tail.test(text))).toBe(true);
    expect(texts.some((text) => whole.test(text))).toBe(true);
    // Each chip says one or the other, never the whole window on both days.
    for (const text of texts) expect(tail.test(text) !== whole.test(text)).toBe(true);
    // The phone list, which runs the time and the title together, says it too.
    expect(document.body.textContent).toMatch(/until\s3:00\sAM · from Monday Night Dive/);
  });

  /**
   * The shop's own divemaster target "binds nothing"
   * (src/features/crew-and-boats/divemaster-ratio.ts) — Today ranks it with the advisory rows and
   * gives it a neutral tone.
   */
  it("draws the shop's own target quietly and an uncrewed boat loudly", () => {
    const under = renderWeek({
      gaps: [{ ...GAP, gap: "crew_below_target" }],
    });
    expect(screen.getAllByText(staff("today.actionKind.crew_below_target")).length).toBeGreaterThan(
      0,
    );
    // The word is always present; only the volume changes.
    expect(under.container.querySelector(".bg-warning-tint")).toBeNull();
    under.unmount();

    const uncrewed = renderWeek({ gaps: [GAP] });
    expect(uncrewed.container.querySelector(".bg-warning-tint")).not.toBeNull();
  });

  // Past the per-instructor ceiling (12 for the student cap) an assistant buys
  // no seat either, so that case names the instructor too (dive-domain review).
  it.each([
    ["en-US", /DM or AI/],
    ["es-ES", /divemaster o AI/],
  ] as const)("names who closes each ratio chip in %s", (locale, assistant) => {
    const t = staffTranslator(locale);
    const over = t("trips.pulse.overRatio");
    const overCeiling = t("trips.pulse.overRatioInstructor");
    const overIntro = t("trips.pulse.overIntroRatio");
    expect(over).toMatch(assistant);
    for (const instructorOnly of [overCeiling, overIntro]) {
      expect(instructorOnly).toMatch(/instructor/);
      expect(instructorOnly).not.toMatch(/divemaster|DM|AI/);
      expect(instructorOnly).not.toBe(t("trips.pulse.needsInstructor"));
    }
    expect(new Set([over, overCeiling, overIntro]).size).toBe(3);
  });

  it("tells a divemaster their ask adds no seats to an intro-ratio gap", () => {
    const dm = renderWeek({
      gaps: [{ ...GAP, gap: "over_intro_ratio" }],
      canManage: false,
      viewer: { personId: "person-1", isCrew: true, holdsInstructorRole: false },
    });

    // Both layouts render at once in jsdom; the note appears in each.
    expect(screen.getAllByText(WORDS.askWontClose).length).toBe(2);
    // The fixture is the shipped sentence, in both locales, and what each one claims is the cap —
    // what the reader does not add — never a monopoly on the fix.
    expect(WORDS.askWontClose).toBe(staffTranslator("en-US")("staffing.week.askWontClose"));
    expect(WORDS.askWontClose).toContain("no seats");
    expect(WORDS.askWontClose).not.toMatch(/closes this gap/);
    const es = staffTranslator("es-ES")("staffing.week.askWontClose");
    expect(es).toContain("plazas");
    expect(es).not.toMatch(/cierra/);
    // And it is a note on the act, not a replacement for it.
    expect(screen.getAllByRole("button", { name: "Ask to work Spiegel Grove" }).length).toBe(2);
    dm.unmount();

    // The reader who can close it is told nothing.
    const instructor = renderWeek({
      gaps: [{ ...GAP, gap: "over_intro_ratio" }],
      canManage: false,
      viewer: { personId: "person-1", isCrew: true, holdsInstructorRole: true },
    });
    expect(screen.queryByText(WORDS.askWontClose)).toBeNull();
    expect(screen.getAllByRole("button", { name: "Ask to work Spiegel Grove" }).length).toBe(2);
    instructor.unmount();

    // Neither is the entry-level cap, which a certified assistant does raise.
    renderWeek({
      gaps: [{ ...GAP, gap: "over_ratio" }],
      canManage: false,
      viewer: { personId: "person-1", isCrew: true, holdsInstructorRole: false },
    });
    expect(screen.queryByText(WORDS.askWontClose)).toBeNull();
  });

  /**
   * **One act per gap cell, and which one is a fact about the reader** (principle 8; the
   * `20260908-one-hand` canvas).
   */
  it("gives a manager the assignment and a crew member the ask, never both", () => {
    const crewViewer = { personId: "person-1", isCrew: true, holdsInstructorRole: false };

    const manager = renderWeek({ gaps: [GAP], canManage: true, viewer: crewViewer });
    expect(screen.getAllByRole("link", { name: "Assign crew to Spiegel Grove" }).length).toBe(2);
    expect(screen.queryByRole("button", { name: "Ask to work Spiegel Grove" })).toBeNull();
    manager.unmount();

    renderWeek({ gaps: [GAP], canManage: false, viewer: crewViewer });
    expect(screen.getAllByRole("button", { name: "Ask to work Spiegel Grove" }).length).toBe(2);
    expect(screen.queryByRole("link", { name: "Assign crew to Spiegel Grove" })).toBeNull();
  });

  it("tells the decider, beside Approve, when approving would not close the gap", () => {
    const ask = (overrides: Partial<CrewAssignmentRequest> = {}): CrewAssignmentRequest => ({
      id: "r1",
      tripId: GAP.tripId,
      personId: "person-2",
      personName: "Sal Moretti",
      inWaterRole: "certified_assistant",
      state: "pending",
      requestedAt: new Date("2026-08-20T00:00:00.000Z"),
      ...overrides,
    });
    const sentence = "Approving this one adds no seats to this session. Only an instructor does.";

    const divemaster = renderWeek({
      gaps: [{ ...GAP, gap: "over_intro_ratio" }],
      requests: [ask()],
    });
    // Both layouts, and the buttons are still there — it informs, never gates.
    expect(screen.getAllByText(sentence).length).toBe(2);
    expect(screen.getAllByRole("button", { name: "Approve" }).length).toBe(2);
    divemaster.unmount();

    // An instructor's ask does close it, so nothing is said.
    const instructor = renderWeek({
      gaps: [{ ...GAP, gap: "over_intro_ratio" }],
      requests: [ask({ inWaterRole: "instructor" })],
    });
    expect(screen.queryByText(sentence)).toBeNull();
    instructor.unmount();

    // And the entry-level cap, which a certified assistant does raise.
    const entryLevel = renderWeek({
      gaps: [{ ...GAP, gap: "over_ratio" }],
      requests: [ask()],
    });
    expect(screen.queryByText(sentence)).toBeNull();
    entryLevel.unmount();

    // It is a note on Approve, so a reader with no Approve to press — the rest
    // of the crew, reading the same week — is told nothing.
    renderWeek({
      gaps: [{ ...GAP, gap: "over_intro_ratio" }],
      requests: [ask()],
      canDecide: false,
    });
    expect(screen.queryByText(sentence)).toBeNull();
  });

  it("names who can't make it and whose place an approval gives, to whoever may answer", () => {
    const ask = {
      id: "r1",
      tripId: GAP.tripId,
      personId: "person-2",
      personName: "Sal Moretti",
      inWaterRole: "certified_assistant" as const,
      state: "pending" as const,
      requestedAt: new Date("2026-08-20T00:00:00.000Z"),
    };
    const gap = {
      ...GAP,
      gap: "cover_needed" as const,
      cover: [
        {
          personId: "person-9",
          fullName: "Rae Cole",
          tripRole: "divemaster" as const,
          shopRoles: ["divemaster"],
        },
      ],
    };
    const people = [{ ...KEIKO, personId: "person-2", name: "Sal Moretti", roles: ["divemaster"] }];
    const { container, unmount } = renderWeek({ people, gaps: [gap], requests: [ask] });
    expect(screen.getAllByText(staff("today.actionKind.cover_needed")).length).toBe(2);
    expect(screen.getAllByText("Rae Cole can’t make it").length).toBe(2);
    expect(screen.getAllByText("Takes Rae Cole’s place").length).toBe(2);
    expect(container.querySelectorAll('input[name="coverPersonId"][value="person-9"]').length).toBe(
      2,
    );
    unmount();

    renderWeek({ people, gaps: [gap], requests: [ask], canDecide: false });
    expect(screen.getAllByText("Rae Cole can’t make it").length).toBe(2);
    expect(screen.queryByText("Takes Rae Cole’s place")).toBeNull();
  });

  it("never puts an answer's form inside a paragraph, which the HTML parser would split", () => {
    // A <p> is closed by the parser at the first <form> in it, so the server's
    // markup and React's tree disagree, React throws the subtree away,
    // and a press on Approve before it is rebuilt is lost (CI 2026-10-12, -13).
    const { container } = renderWeek({
      gaps: [{ ...GAP, gap: "over_intro_ratio" }],
      requests: [
        {
          id: "r1",
          tripId: GAP.tripId,
          personId: "person-2",
          personName: "Sal Moretti",
          inWaterRole: "certified_assistant",
          state: "pending",
          requestedAt: new Date("2026-08-20T00:00:00.000Z"),
        },
      ],
    });
    // The phone list's Approve and Decline are the two forms at stake.
    expect(screen.getAllByRole("button", { name: "Approve" }).length).toBe(2);
    expect(container.querySelectorAll("p form")).toHaveLength(0);
  });

  it("names the current day with a word as well as an ink", () => {
    const { container } = renderWeek();

    const grid = within(container).getAllByText("Today");
    expect(grid.length).toBeGreaterThan(0);
  });
});

/**
 * **The clash a week-planning manager was never shown**. One divemaster on two hulls at the same
 * hours is a state `setTripCrew` refuses to write, so a shop only reaches it through a write that
 * moves the **boat** without reading the roster — `moveTrip`, the departure's own Details form, or
 * reinstating a called-off boat (`crewClashes` names all three) — and the Move panel that warned
 * about the first of those closed the moment the move went through, leaving the surface a shop
 * actually plans the week on showing the same person on both boats as if that were a shift pattern.
 */
describe("StaffingWeek standing crew clash", () => {
  /** Thursday, Key Largo: the 9:00 AM reef drift and the 10:00 AM wreck. */
  const DRIFT = {
    tripId: "trip-drift",
    title: "Reef drift",
    meetings: [
      {
        startsAt: new Date("2026-08-27T13:00:00.000Z"),
        endsAt: new Date("2026-08-27T17:00:00.000Z"),
      },
    ],
  };
  const WRECK = {
    tripId: "trip-wreck",
    title: "Spiegel Grove",
    meetings: [
      {
        startsAt: new Date("2026-08-27T14:00:00.000Z"),
        endsAt: new Date("2026-08-27T18:00:00.000Z"),
      },
    ],
  };
  /** The same Thursday, 3:00 PM: an ordinary second shift, not a clash. */
  const AFTERNOON = {
    tripId: "trip-afternoon",
    title: "Afternoon single",
    meetings: [
      {
        startsAt: new Date("2026-08-27T19:00:00.000Z"),
        endsAt: new Date("2026-08-27T22:00:00.000Z"),
      },
    ],
  };

  /**
   * **Both renderings, asserted separately**. This component draws the week twice — the
   * seven-column grid from `lg` up and a day list below it — and jsdom renders both subtrees
   * whatever the viewport says, so a singular `getByText` here would pass with the line missing
   * from one branch: two matches throw.
   */
  function branches(container: HTMLElement) {
    const grid = container.querySelector<HTMLElement>('[class~="xl:block"]');
    // The calendar strip is the first `xl:hidden` block; the open day's list is the last.
    const list = [...container.querySelectorAll<HTMLElement>('[class~="xl:hidden"]')].at(-1);
    if (!grid || !list) throw new Error("the week should render a grid and a day list");
    return { grid, list };
  }

  it("names the other departure once, under the earlier chip, in the day the overlap falls", () => {
    const { container } = renderWeek({ people: [{ ...KEIKO, crewingTrips: [DRIFT, WRECK] }] });
    const { grid, list } = branches(container);

    // One clash, one line: the two chips sit side by side in the same day, so the earlier boat
    // names the later one and the later one does not say it back.
    for (const branch of [grid, list]) {
      expect(within(branch).getByText("Also scheduled on Spiegel Grove")).toBeVisible();
      expect(within(branch).queryByText("Also scheduled on Reef drift")).toBeNull();
    }
  });

  /**
   * The clash rides inside the day list's own link, so the sentence joins that link's accessible
   * name — which is why neither rendering needs a live region of its own, and why the departure
   * page's line is the only announced copy of this fact.
   */
  it("carries the clash inside the phone list's departure link", () => {
    const { container } = renderWeek({ people: [{ ...KEIKO, crewingTrips: [DRIFT, WRECK] }] });
    const { list } = branches(container);

    const link = within(list).getByText("Also scheduled on Spiegel Grove").closest("a");
    expect(link).toHaveAttribute("href", "/shop/blue-mantis/trips/trip-drift?view=edit#crew");
    expect(within(list).queryByRole("alert")).toBeNull();
    expect(within(list).queryByRole("status")).toBeNull();
  });

  /**
   * The silent case, and the assertion most likely to be dropped: a morning boat and an afternoon
   * boat are how a divemaster works a day, and the roster allows it on purpose.
   */
  it("says nothing about an ordinary double shift", () => {
    const { container } = renderWeek({ people: [{ ...KEIKO, crewingTrips: [DRIFT, AFTERNOON] }] });
    const { grid, list } = branches(container);

    for (const branch of [grid, list]) {
      expect(within(branch).queryByText(/^Also scheduled on /)).toBeNull();
      // The chips themselves are both there — the absence above is about the
      // warning, not about a week that failed to render.
      expect(within(branch).getAllByText(/Reef drift/).length).toBeGreaterThan(0);
      expect(within(branch).getAllByText(/Afternoon single/).length).toBeGreaterThan(0);
    }
  });
});

/** **The week's geometry, pinned as classes**. */
describe("StaffingWeek geometry", () => {
  function branches(container: HTMLElement) {
    const grid = container.querySelector<HTMLElement>('[class~="xl:block"]');
    // The calendar strip is the first `xl:hidden` block; the open day's list is the last.
    const list = [...container.querySelectorAll<HTMLElement>('[class~="xl:hidden"]')].at(-1);
    if (!grid || !list) throw new Error("the week should render a grid and a day list");
    return { grid, list };
  }
  const horizontalInset = (element: Element | undefined) =>
    [...(element?.classList ?? [])].filter((token) => /^p[xse]-/.test(token));

  it("starts the person column's words on the page's own edge", () => {
    const { container } = renderWeek({ gaps: [GAP] });
    const rows = [...branches(container).grid.querySelectorAll("tr")];
    expect(rows).toHaveLength(3);
    // The gap row leads the people: a boat short of crew is the week's news.
    expect(
      within(instance(rows[1], HTMLElement)).getByText(staff("staffing.week.needsCrew")),
    ).toBeVisible();
    for (const row of rows) {
      expect(row.firstElementChild).toHaveClass("pe-2");
      expect(row.firstElementChild).not.toHaveClass("px-2");
    }
  });

  /** And its rules are a ledger row's. */
  it("draws each grid row on the ledger's box, so its rules end where the page's do", () => {
    const { container } = renderWeek({ gaps: [GAP] });
    const { grid } = branches(container);
    expect(grid).not.toHaveClass("border-t");
    expect(grid).not.toHaveClass("border-b");
    for (const row of grid.querySelectorAll("tr"))
      expect(row).toHaveClass(...ledgerRowBoxClass.split(" "));
  });

  it("insets each day's label as its day cells inset their chips", () => {
    const { container } = renderWeek({ gaps: [GAP] });
    const [header, person, gapRow] = branches(container).grid.querySelectorAll("tr");
    const heads = [...header.children].slice(1);
    expect(heads).toHaveLength(7);
    for (const [index, head] of heads.entries()) {
      expect(horizontalInset(head)).toEqual(["px-1.5"]);
      expect(horizontalInset(head)).toEqual(horizontalInset(person.children[index + 1]));
      expect(horizontalInset(head)).toEqual(horizontalInset(gapRow.children[index + 1]));
    }
  });

  /**
   * K-499: `pt-3 pb-2` set the band's caps 15px under its top rule and 12px
   * over its bottom one, 1.5px below the band's centre. One inset each side.
   */
  it("centers the day-header band's labels between its rules", () => {
    const { container } = renderWeek();
    const [header] = branches(container).grid.querySelectorAll("tr");
    for (const cell of header.children) {
      expect(cell).toHaveClass("py-2.5");
      expect(cell).not.toHaveClass("pt-3");
      expect(cell).not.toHaveClass("pb-2");
    }
  });

  /** One of each chip kind, in Thursday's column and Wednesday's. */
  function renderEveryChip({ canManage = true } = {}) {
    const rendered = renderWeek({
      canManage,
      people: [
        {
          ...KEIKO,
          crewingTrips: [
            {
              tripId: "trip-drift",
              title: "Reef drift",
              meetings: [
                {
                  startsAt: new Date("2026-08-27T13:00:00.000Z"),
                  endsAt: new Date("2026-08-27T17:00:00.000Z"),
                },
              ],
            },
          ],
        },
      ],
      blocks: [
        {
          id: "away-1",
          personId: KEIKO.personId,
          startsOn: "2026-08-26",
          endsOn: "2026-08-26",
          note: null,
        },
      ],
      gaps: [GAP],
    });
    const { grid } = branches(rendered.container);
    const chips = {
      shift: canManage
        ? grid.querySelector("summary")
        : within(grid).getByText("6:30 AM – 12:00 PM").closest("span.flex-col")?.parentElement,
      crew: grid.querySelector('a[href="/shop/blue-mantis/trips/trip-drift?view=edit#crew"]'),
      away: within(grid).getByText(staff("staffing.week.away")).parentElement,
      gap: within(grid).getByText(staff("today.actionKind.uncrewed_departure")).parentElement,
    };
    return { ...rendered, grid, chips };
  }

  it("reserves one 1px border on every chip kind, so their words share an edge", () => {
    for (const canManage of [true, false]) {
      const { chips, unmount } = renderEveryChip({ canManage });
      for (const [kind, chip] of Object.entries(chips)) {
        expect(chip, kind).not.toBeNull();
        expect(chip, kind).toHaveClass("border", "rounded-lg", "px-2", "py-1.5");
      }
      unmount();
    }
  });

  /** A box's start inset, in px, from its classes: its 1px edge, then its padding. */
  function startInset(element: Element | null | undefined) {
    const tokens = [...(element?.classList ?? [])];
    const edge = tokens.some((token) => ["border", "border-x", "border-s"].includes(token)) ? 1 : 0;
    const padding = tokens.map((token) => /^p[xs]-(\d+(?:\.\d+)?)$/.exec(token)).find(Boolean);
    return edge + (padding ? Number(padding[1]) * 4 : 0);
  }

  it("starts the opened shift's words on the chip's own inset", () => {
    const { chips } = renderEveryChip();
    const disclosure = chips.shift?.nextElementSibling;
    expect(disclosure).not.toBeNull();
    expect(startInset(chips.shift)).toBe(9);
    expect(startInset(disclosure)).toBe(startInset(chips.shift));
    expect(disclosure).toHaveClass("border-transparent");
  });

  /**
   * A translucent copy of a chip's own fill is lighter over the page's ground, not deeper, so the
   * hover steps the fill itself.
   */
  it("hovers each chip a person can press a step past its rest, never a fainter copy of it", () => {
    const { chips } = renderEveryChip();
    for (const [kind, chip] of [
      ["shift", chips.shift],
      ["crew", chips.crew],
    ] as const) {
      const tokens = [...(chip?.classList ?? [])];
      const rest = tokens.filter((token) => /^(?:bg|border)-/.test(token));
      const hover = tokens.filter((token) => token.startsWith("hover:"));
      expect(hover.length, kind).toBeGreaterThan(0);
      expect(
        hover.filter((token) => token.startsWith("hover:bg-")),
        kind,
      ).toEqual([]);
      for (const paint of rest) {
        for (const token of hover) {
          expect(token, kind).not.toBe(`hover:${paint}`);
          expect(token.startsWith(`hover:${paint}/`), `${kind}: ${token}`).toBe(false);
        }
      }
    }
    expect(chips.shift).toHaveClass("hover:border-border-strong");
    expect(chips.crew).toHaveClass("hover:border-primary/50");
  });

  it("draws the warning glyph one way per type size, centered on its line", () => {
    const { container } = renderWeek({
      people: [
        {
          ...KEIKO,
          crewingTrips: [
            {
              tripId: "trip-drift",
              title: "Reef drift",
              meetings: [
                {
                  startsAt: new Date("2026-08-27T13:00:00.000Z"),
                  endsAt: new Date("2026-08-27T17:00:00.000Z"),
                },
              ],
            },
            {
              tripId: "trip-wreck",
              title: "Wreck charter",
              meetings: [
                {
                  startsAt: new Date("2026-08-27T14:00:00.000Z"),
                  endsAt: new Date("2026-08-27T18:00:00.000Z"),
                },
              ],
            },
          ],
        },
      ],
      blocks: [
        {
          id: "away-1",
          personId: KEIKO.personId,
          startsOn: THURSDAY,
          endsOn: THURSDAY,
          note: null,
        },
      ],
      gaps: [GAP],
    });
    const { grid, list } = branches(container);
    const lineOf = (words: HTMLElement) => instance(words.parentElement, HTMLElement);
    const chipLines = [
      ...within(grid)
        .getAllByText(/^Also scheduled on /)
        .map(lineOf),
      ...within(grid)
        .getAllByText(/^Away /)
        .map(lineOf),
      instance(grid.querySelector<HTMLElement>(".bg-warning-tint > span"), HTMLElement),
    ];
    const listLines = within(list)
      .getAllByText(/^Also scheduled on /)
      .map(lineOf);
    // One clash line (said once, under the earlier boat), two away lines and
    // the gap's; one clash line in the list.
    expect(chipLines).toHaveLength(4);
    expect(listLines).toHaveLength(1);

    for (const [lines, gap, glyph] of [
      [chipLines, "gap-1", "size-3"],
      [listLines, "gap-1.5", "size-3.5"],
    ] as const) {
      for (const line of lines) {
        expect(line).toHaveClass("flex", "items-start", gap);
        const box = line.firstElementChild;
        expect(box).toHaveClass("flex", "h-lh", "shrink-0", "items-center");
        const mark = box?.querySelector("svg");
        expect(mark).toHaveClass(glyph);
        expect(mark).not.toHaveClass("mt-0.5");
      }
    }
  });

  it("gives the grid's Assign a 44px target, spelled as the ask beside it is", () => {
    const { container } = renderWeek({ gaps: [GAP] });
    const { grid } = branches(container);
    const assign = within(grid).getByRole("link", { name: "Assign crew to Spiegel Grove" });
    expect(assign).toHaveClass("min-h-11");
    expect(rendersFlush(assign, "link", "sm")).toBe(true);
    cleanup();

    const crew = renderWeek({
      gaps: [GAP],
      canManage: false,
      viewer: { personId: "person-1", isCrew: true, holdsInstructorRole: false },
    });
    const ask = within(branches(crew.container).grid).getByRole("button", {
      name: "Ask to work Spiegel Grove",
    });
    expect(rendersFlush(ask, "link", "sm")).toBe(true);
  });

  it("closes itself in both renderings, and hangs a row under it on its closing rule alone", () => {
    const { container } = renderWeek({ gaps: [GAP] });
    const { grid, list } = branches(container);
    expect(grid.querySelector("tbody > tr:last-child")).toHaveClass("last:border-b");
    const lastRows = list.querySelectorAll("ul > li:last-child");
    expect(lastRows.length).toBeGreaterThan(0);
    expect(lastRows[lastRows.length - 1]).toHaveClass("last:border-b");

    const tail = weekTailRowClass.split(" ");
    expect(tail).toEqual(expect.arrayContaining([...ledgerRowRoomClass.split(" "), "border-b"]));
    expect(tail.filter((token) => /(?:^|:)border-t$/.test(token))).toEqual([]);
    expect(tail).not.toContain("last:border-b");

    const nobodyWorking: WeekPerson = { ...KEIKO, shifts: [] };
    cleanup();
    const empty = branches(renderWeek({ people: [nobodyWorking] }).container).list;
    expect(empty.children).toHaveLength(1);
    expect(empty.lastElementChild).toHaveTextContent(WORDS.empty);
    expect(empty.lastElementChild).toHaveClass(...ledgerRowBoxClass.split(" "));
    expect(empty.lastElementChild).toHaveClass("last:border-b");

    cleanup();
    const awayOnly = branches(
      renderWeek({
        people: [nobodyWorking],
        blocks: [
          {
            id: "away-1",
            personId: KEIKO.personId,
            startsOn: THURSDAY,
            endsOn: THURSDAY,
            note: "Family trip",
          },
        ],
      }).container,
    ).list;
    expect(awayOnly).not.toHaveTextContent(WORDS.empty);
    expect(awayOnly.children).toHaveLength(1);
    const row = within(awayOnly).getByText("Keiko Tanaka").closest("li");
    expect(row).toHaveTextContent("Away · Family trip");
    expect(row).toBe(awayOnly.querySelector("ul > li:last-child"));
    expect(row).toHaveClass("last:border-b");
  });
});
