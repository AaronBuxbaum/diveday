// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { groupLabelClass } from "@/components/ui/group-label";
import { navigateTo } from "@/test/client-navigation";
import { renderStaff } from "@/test/staff-intl";
import { ScheduleBuilder } from "./ScheduleBuilder";
import {
  actions,
  baseTrip,
  type FixtureDay,
  loadMovePreflight,
  loadOptions,
  MORE,
  PRICE,
  resetScheduleBuilderFixtures,
  weekFrom,
  words,
} from "./schedule-builder-test-fixtures";

beforeEach(() => navigateTo("/shop/blue-mantis/schedule/board"));
afterEach(resetScheduleBuilderFixtures);

/**
 * **The move panel's impact preview**. The whole feature is a read: the panel says what moving this
 * departure will cost — who has already been told the date, the crew rostered onto it, the kit that
 * travels, the money already taken — before the form is filled in.
 */
describe("ScheduleBuilder move impact preview (issue #1203)", () => {
  const days: FixtureDay[] = [
    {
      dateIso: "2026-08-01",
      label: "Sat, Aug 1",
      parts: { weekday: "Sat", day: "1", month: "Aug" },
      trips: [baseTrip()],
    },
  ];

  function renderBoard() {
    return renderStaff(
      <ScheduleBuilder
        context={{
          shopSlug: "blue-mantis",
          week: weekFrom(days),
          loadOptions,
          loadMovePreflight,
          price: PRICE,
          actions,
          defaultDateIso: "2026-08-01",
          canConfigure: true,
          locale: "en-US",
          timeZoneLabel: "ET",
          more: MORE,
          initialCourse: null,
          openAdd: "closed",
        }}
      />,
    );
  }

  async function openMovePanel() {
    await userEvent.click(
      screen.getByRole("button", { name: /^Move, copy, or remove Two-Tank Reef/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: /^Move Two-Tank Reef/ }));
  }

  it("keeps a native date edit when departure time rerenders the form and submits both", async () => {
    renderBoard();
    await openMovePanel();
    const date = screen.getByLabelText(words("schedule.builder.newDate"));
    fireEvent.input(date, { target: { value: "2026-08-06" } });
    expect(date).toHaveValue("2026-08-06");
    fireEvent.change(
      screen.getByLabelText(words("schedule.builder.newDepartureTime", { timeZone: "ET" })),
      {
        target: { value: "10:00" },
      },
    );
    expect(date).toHaveValue("2026-08-06");
    await waitFor(() =>
      expect(loadMovePreflight).toHaveBeenLastCalledWith("trip-1", {
        date: "2026-08-06",
        startTime: "10:00",
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: words("schedule.builder.moveIt") }));
    await waitFor(() => expect(actions.move).toHaveBeenCalled());
    const submitted = vi.mocked(actions.move).mock.calls[0][0];
    expect(submitted.get("date")).toBe("2026-08-06");
    expect(submitted.get("startTime")).toBe("10:00");
  });

  it("keeps time-first edits and discards both fields when cancelled and reopened", async () => {
    renderBoard();
    await openMovePanel();
    fireEvent.change(
      screen.getByLabelText(words("schedule.builder.newDepartureTime", { timeZone: "ET" })),
      {
        target: { value: "10:00" },
      },
    );
    fireEvent.input(screen.getByLabelText(words("schedule.builder.newDate")), {
      target: { value: "2026-08-06" },
    });
    await waitFor(() =>
      expect(loadMovePreflight).toHaveBeenLastCalledWith("trip-1", {
        date: "2026-08-06",
        startTime: "10:00",
      }),
    );
    expect(
      screen.getByLabelText(words("schedule.builder.newDepartureTime", { timeZone: "ET" })),
    ).toHaveValue("10:00 AM");
    await userEvent.click(screen.getByRole("button", { name: words("schedule.builder.cancel") }));
    expect(screen.queryByLabelText(words("schedule.builder.newDate"))).toBeNull();
    expect(actions.move).not.toHaveBeenCalled();
    await openMovePanel();
    expect(screen.getByLabelText(words("schedule.builder.newDate"))).toHaveValue("2026-08-01");
    expect(
      screen.getByLabelText(words("schedule.builder.newDepartureTime", { timeZone: "ET" })),
    ).toHaveValue("8:30 AM");
  });

  /**
   * The board carries a page of departures and every panel on it is closed, so the counts are asked
   * for on the path that opens one — never shipped with the render.
   */
  it("asks for nothing until a move panel is opened", async () => {
    renderBoard();
    expect(loadMovePreflight).not.toHaveBeenCalled();

    await openMovePanel();
    // `null` for the date: the panel opens on the date the departure already
    // sits on, and moving a boat to where it is has no consequences to preview.
    expect(loadMovePreflight).toHaveBeenCalledWith("trip-1", null);
  });

  it("says what the move will cost, once it knows", async () => {
    loadMovePreflight.mockImplementation(async () => ({
      blocked: null,
      sections: [
        { kind: "told", reminded: 4 },
        { kind: "gear", count: 1 },
        { kind: "money", paid: 5, cancellationWindowHours: 48 },
      ],
    }));
    renderBoard();
    await openMovePanel();

    expect(
      await screen.findByText(
        "4 divers have already been told this date. Moving it tells them the new one.",
      ),
    ).toBeInTheDocument();
    // Singular and plural both resolved server-side, picked here by count.
    expect(
      screen.getByText(
        "1 reserved unit travels with it; anything the new dates already have spoken for is released.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("5 seats are already paid.")).toBeInTheDocument();
    expect(screen.getByText("Cancellations close 48 hours before it departs.")).toBeInTheDocument();
    expect(screen.getByText(words("schedule.builder.impactTitle"))).toBeInTheDocument();
  });

  /**
   * "If you move it" is a group label like every other in the app, not a small-caps line spelled by
   * hand at a quarter of their letter-spacing.
   */
  it("titles the consequences with the app's one group label", async () => {
    loadMovePreflight.mockImplementation(async () => ({
      blocked: null,
      sections: [{ kind: "gear", count: 1 }],
    }));
    renderBoard();
    await openMovePanel();

    const title = await screen.findByText(words("schedule.builder.impactTitle"));
    expect(title).toHaveClass(...groupLabelClass("muted").split(" "));
    expect(title).not.toHaveClass("tracking-wide");
  });

  /**
   * **The clash is not a footnote**. Every other line here is a cost of going ahead — letters to
   * write, kit to re-reserve. The clash is a state `setTripCrew`/`changeTripCrew` refuse outright
   * and the manifest prints twice, so it is announced and carries the blocked line's weight while
   * the gear count stays under the heading.
   */
  it("says a crew clash as an alert, not a footnote", async () => {
    loadMovePreflight.mockImplementation(async () => ({
      blocked: null,
      sections: [
        { kind: "crew", clashes: [{ name: "Marisol", departure: "Thu 07:00 Night Dive" }] },
        { kind: "crewAway", names: ["Ivo"] },
        { kind: "gear", count: 1 },
      ],
    }));
    renderBoard();
    await openMovePanel();

    const clash = await screen.findByText(
      "Marisol is already scheduled on Thu 07:00 Night Dive at that time.",
    );
    expect(clash).toHaveClass("text-warning");
    expect(screen.getAllByRole("alert")).toContain(clash);

    const gear = screen.getByText(
      "1 reserved unit travels with it; anything the new dates already have spoken for is released.",
    );
    const away = screen.getByText("Ivo has told you they are away then.");
    for (const line of [gear, away]) {
      expect(line.closest("ul")).not.toBeNull();
    }
    for (const alert of screen.getAllByRole("alert")) {
      expect(alert).not.toHaveTextContent(
        "1 reserved unit travels with it; anything the new dates already have spoken for is released.",
      );
      expect(alert).not.toHaveTextContent("Ivo has told you they are away then.");
    }
    expect(screen.getByText(words("schedule.builder.impactTitle"))).toBeInTheDocument();
  });

  /**
   * **A tight turnaround is advice** (issue #2141, Aaron's decision (b)): one
   * muted line per near miss, under every clash line, naming the other
   * departure and the minutes — never an alert, and the Move button stays.
   */
  it("says a tight turnaround under the clash lines, muted, and keeps the move", async () => {
    loadMovePreflight.mockImplementation(async () => ({
      blocked: null,
      sections: [
        { kind: "boat", clashes: [{ boat: "Mantis I", departure: "Night Dive" }] },
        {
          kind: "turnaround",
          items: [
            { kind: "boat", name: "Mantis I", departure: "Afternoon Wreck", minutes: 10 },
            { kind: "crew", name: "Marisol", departure: "Shore Intro", minutes: 20 },
          ],
        },
      ],
    }));
    renderBoard();
    await openMovePanel();

    const boatLine = await screen.findByText(
      "Tight turnaround: Mantis I has 10 min between this and Afternoon Wreck.",
    );
    const crewLine = screen.getByText(
      "Tight turnaround: Marisol has 20 min between this and Shore Intro, from another meeting point.",
    );
    for (const line of [boatLine, crewLine]) {
      expect(line.closest("ul")).not.toBeNull();
      expect(line).not.toHaveClass("text-warning");
    }
    for (const alert of screen.getAllByRole("alert")) {
      expect(alert).not.toHaveTextContent("Tight turnaround");
    }
    const clash = screen.getByText("Mantis I is already out on Night Dive at that time.");
    expect(clash.compareDocumentPosition(boatLine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: words("schedule.builder.moveIt") })).toBeEnabled();
  });

  /** A clash on its own prints no "If you move it" heading over one grey line. */
  it("renders the alert with no heading when the clash is the only consequence", async () => {
    loadMovePreflight.mockImplementation(async () => ({
      blocked: null,
      sections: [
        { kind: "crew", clashes: [{ name: "Marisol", departure: "Thu 07:00 Night Dive" }] },
      ],
    }));
    renderBoard();
    await openMovePanel();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Marisol is already scheduled on Thu 07:00 Night Dive at that time.",
    );
    expect(screen.queryByText(words("schedule.builder.impactTitle"))).toBeNull();
  });

  /**
   * **Louder, never a gate.** Issue #1345 asked whether `moveTrip` should refuse a clash or quietly
   * drop the clashing people; the answer was neither — the owner assigns crew, and a panel that
   * disabled its own button would be the preview becoming the gate the blocked-line test above
   * deliberately is not either.
   */
  it("still lets the move go through with a clash on screen", async () => {
    loadMovePreflight.mockImplementation(async () => ({
      blocked: null,
      sections: [
        {
          kind: "crew",
          clashes: [
            { name: "Marisol", departure: "Thu 07:00 Night Dive" },
            { name: "Ivo", departure: "Thu 08:00 Reef Drift" },
          ],
        },
      ],
    }));
    renderBoard();
    await openMovePanel();

    // One alert per person, not one paragraph naming both: a screen reader
    // announces two clashes the way it announces two facts.
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    expect(screen.getByRole("button", { name: words("schedule.builder.moveIt") })).toBeEnabled();
  });

  /** The restraint case. */
  it("renders no block at all for a departure with no consequences", async () => {
    renderBoard();
    await openMovePanel();

    await waitFor(() => expect(loadMovePreflight).toHaveBeenCalled());
    expect(screen.queryByText(words("schedule.builder.impactTitle"))).toBeNull();
    expect(screen.getByLabelText(words("schedule.builder.newDate"))).toBeInTheDocument();
  });

  /**
   * A preview is a courtesy, never a gate: if the read fails the panel is the
   * two fields and the button it has always been, with no error furniture.
   */
  it("leaves the form untouched when the read fails", async () => {
    loadMovePreflight.mockImplementation(async () => {
      throw new Error("nope");
    });
    renderBoard();
    await openMovePanel();

    await waitFor(() => expect(loadMovePreflight).toHaveBeenCalled());
    expect(screen.queryByText(words("schedule.builder.impactTitle"))).toBeNull();
    expect(screen.getByLabelText(words("schedule.builder.newDate"))).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: words("schedule.builder.moveIt") }),
    ).toBeInTheDocument();
  });

  /** Said up front, in the words the post-move notice would have used. */
  it("warns before the form is filled in when the departure cannot move", async () => {
    loadMovePreflight.mockImplementation(async () => ({
      blocked: "already_sailed",
      sections: [{ kind: "told", reminded: 6 }],
    }));
    renderBoard();
    await openMovePanel();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(words("schedule.notices.alreadySailed"));
    expect(screen.getByRole("button", { name: words("schedule.builder.moveIt") })).toBeEnabled();
    // The facts survive the refusal — they are why it is worth reading.
    expect(
      screen.getByText(
        "6 divers have already been told this date. Moving it tells them the new one.",
      ),
    ).toBeInTheDocument();
  });

  it("names the canceled refusal instead, when that is the one that applies", async () => {
    loadMovePreflight.mockImplementation(async () => ({
      blocked: "not_scheduled",
      sections: [],
    }));
    renderBoard();
    await openMovePanel();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      words("schedule.notices.notScheduled"),
    );
  });

  /** Two departures, two previews. */
  it("asks again for a different departure", async () => {
    const twoDays: FixtureDay[] = [
      {
        ...days[0],
        trips: [baseTrip(), baseTrip({ id: "trip-2", title: "Night Dive" })],
      },
    ];
    renderStaff(
      <ScheduleBuilder
        context={{
          shopSlug: "blue-mantis",
          week: weekFrom(twoDays),
          loadOptions,
          loadMovePreflight,
          price: PRICE,
          actions,
          defaultDateIso: "2026-08-01",
          canConfigure: true,
          locale: "en-US",
          timeZoneLabel: "ET",
          more: MORE,
          initialCourse: null,
          openAdd: "closed",
        }}
      />,
    );

    await openMovePanel();
    await waitFor(() => expect(loadMovePreflight).toHaveBeenCalledWith("trip-1", null));

    await userEvent.click(
      screen.getByRole("button", { name: /^Move, copy, or remove Night Dive/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: /^Move Night Dive/ }));
    await waitFor(() => expect(loadMovePreflight).toHaveBeenCalledWith("trip-2", null));
  });

  /**
   * **The two crew lines, and the re-read that makes them possible**. Every other line in this
   * preview is a property of the departure and is the same wherever it lands, so only the crew
   * lines need the re-read when the date or time changes.
   */
  it("asks again, with the date and the time, when either changes", async () => {
    loadMovePreflight.mockImplementation(
      async (_tripId: string, target: { date: string; startTime: string } | null) => ({
        blocked: null,
        sections:
          target?.date === "2026-08-06"
            ? [
                {
                  kind: "crew" as const,
                  clashes: [{ name: "Marcus Webb", departure: "Night Dive" }],
                },
              ]
            : [],
      }),
    );
    renderBoard();
    await openMovePanel();
    await waitFor(() => expect(loadMovePreflight).toHaveBeenCalledWith("trip-1", null));

    fireEvent.change(screen.getByLabelText(words("schedule.builder.newDate")), {
      target: { value: "2026-08-06" },
    });

    // The other boat is named, because otherwise the reader has to leave the
    // panel to find out whether "another departure" is the 07:00 or the 15:00
    // — which is the question they opened it to settle.
    expect(
      await screen.findByText("Marcus Webb is already scheduled on Night Dive at that time."),
    ).toBeInTheDocument();
    expect(loadMovePreflight).toHaveBeenCalledWith("trip-1", {
      date: "2026-08-06",
      startTime: "08:30",
    });

    // The time is part of the question too, so changing it asks again.
    fireEvent.change(
      screen.getByLabelText(words("schedule.builder.newDepartureTime", { timeZone: "ET" })),
      {
        target: { value: "14:00" },
      },
    );
    await waitFor(() =>
      expect(loadMovePreflight).toHaveBeenCalledWith("trip-1", {
        date: "2026-08-06",
        startTime: "14:00",
      }),
    );
  });

  /**
   * The blackout is a separate sentence because it is a separate fact — the crew member's own
   * statement, which the app holds and which *informs rather than gates*, so nobody
   * is taken off a boat by it and no clash is ever found for it.
   */
  it("says who has told the shop they are away, in its own words", async () => {
    loadMovePreflight.mockImplementation(async (_tripId: string, target) => ({
      blocked: null,
      sections: target ? [{ kind: "crewAway" as const, names: ["Talia Okonkwo"] }] : [],
    }));
    renderBoard();
    await openMovePanel();
    fireEvent.change(screen.getByLabelText(words("schedule.builder.newDate")), {
      target: { value: "2026-08-06" },
    });

    expect(
      await screen.findByText("Talia Okonkwo has told you they are away then."),
    ).toBeInTheDocument();
  });

  /**
   * **One hull, one departure at a time** (H-20260916-may-one-hull-carry): the hull's own
   * overlap is announced at the clash's weight, above the crew line.
   */
  it("announces the hull already out at those hours, ahead of the crew", async () => {
    loadMovePreflight.mockImplementation(async (_tripId: string, target) => ({
      blocked: null,
      sections: target
        ? [
            {
              kind: "boat" as const,
              clashes: [{ boat: "Mantis I", departure: "Night Dive" }],
            },
            {
              kind: "crew" as const,
              clashes: [{ name: "Marcus Webb", departure: "Night Dive" }],
            },
          ]
        : [],
    }));
    renderBoard();
    await openMovePanel();
    fireEvent.change(screen.getByLabelText(words("schedule.builder.newDate")), {
      target: { value: "2026-08-06" },
    });

    const boatLine = await screen.findByText("Mantis I is already out on Night Dive at that time.");
    expect(boatLine).toHaveAttribute("role", "alert");
    const alerts = screen.getAllByRole("alert").map((node) => node.textContent);
    expect(alerts).toEqual([
      "Mantis I is already out on Night Dive at that time.",
      "Marcus Webb is already scheduled on Night Dive at that time.",
    ]);
  });

  it("names each of them on its own line, never a count of them", async () => {
    // The deliberate call the ticket turns on: a count read `crew: 2` on 24 of the demo board's 25
    // departures, and the row this panel opens under already prints the crew's names.
    loadMovePreflight.mockImplementation(async (_tripId: string, target) => ({
      blocked: null,
      sections: target
        ? [
            {
              kind: "crew" as const,
              clashes: [
                { name: "Marcus Webb", departure: "Night Dive" },
                { name: "Talia Okonkwo", departure: "Two-Tank Reef" },
              ],
            },
          ]
        : [],
    }));
    renderBoard();
    await openMovePanel();
    fireEvent.change(screen.getByLabelText(words("schedule.builder.newDate")), {
      target: { value: "2026-08-06" },
    });

    expect(
      await screen.findByText("Marcus Webb is already scheduled on Night Dive at that time."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Talia Okonkwo is already scheduled on Two-Tank Reef at that time."),
    ).toBeInTheDocument();
  });

  it("asks nothing new when the fields return to where the departure already is", async () => {
    renderBoard();
    await openMovePanel();
    await waitFor(() => expect(loadMovePreflight).toHaveBeenCalledWith("trip-1", null));

    fireEvent.change(screen.getByLabelText(words("schedule.builder.newDate")), {
      target: { value: "2026-08-06" },
    });
    await waitFor(() =>
      expect(loadMovePreflight).toHaveBeenCalledWith("trip-1", {
        date: "2026-08-06",
        startTime: "08:30",
      }),
    );

    fireEvent.change(screen.getByLabelText(words("schedule.builder.newDate")), {
      target: { value: "2026-08-01" },
    });
    await waitFor(() => expect(loadMovePreflight.mock.calls.at(-1)).toEqual(["trip-1", null]));
    // Three reads for three distinct answers, not one per keystroke: a date or
    // time input publishes a value only once all its segments are filled.
    expect(loadMovePreflight).toHaveBeenCalledTimes(3);
  });
});
