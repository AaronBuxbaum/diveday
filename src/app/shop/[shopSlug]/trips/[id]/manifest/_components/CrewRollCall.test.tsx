// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TONE_PANEL_CLASS } from "@/components/ui/card";
import { staffTranslator } from "@/i18n/staff-messages";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import type { RollCallCheckpoint, RollCallRecord } from "@/lib/boarding/manifests";
import { CrewRollCall } from "./CrewRollCall";
import { renderOnDeck } from "./diver-roll-call-test-fixtures";

afterEach(cleanup);

const t = staffTranslator("en-US");

function crew(overrides: Partial<TripManifest["crew"][number]> = {}): TripManifest["crew"][number] {
  return {
    id: "00000000-0000-4000-8000-0000000000c1",
    fullName: "Keiko Tanaka",
    roles: ["divemaster"],
    standingRatings: [],
    emergencyContactName: "Haru Tanaka",
    emergencyContactPhone: "+81-3-555-0103",
    buddyTeams: [],
    buddyAlert: null,
    ...overrides,
  } as TripManifest["crew"][number];
}

function notBackAt(): RollCallRecord {
  return {
    state: "not_boarded",
    occurredAt: new Date("2026-09-11T12:29:00.000Z"),
    recordedByName: "Sal Moretti",
  } as RollCallRecord;
}

function renderCrew({
  members,
  checkpoint = "after_dive_1",
}: {
  members: TripManifest["crew"];
  checkpoint?: RollCallCheckpoint;
}) {
  return render(
    <CrewRollCall
      crew={members}
      divers={[]}
      checkpoint={checkpoint}
      isDeparture={checkpoint === "departure"}
      locale="en-US"
      timezone="America/New_York"
      buddyTeamLabel={() => null}
      t={t}
    />,
  );
}

function hiddenAtRest(element: HTMLElement): boolean {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.classList.contains("hidden")) return true;
  }
  return false;
}

function dangerToned(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[class]")].filter(
    (element) =>
      /(^|[\s:/])(text|bg|border|ring|from|to|via)-danger(\b|-)/.test(element.className) &&
      !hiddenAtRest(element),
  );
}

/**
 * **No crew is a card in a tone, not a box of its own shape.** With nobody
 * assigned, the warning panel stands where the crew list's card would, under
 * the same heading — so it takes that card's geometry (`TONE_PANEL_CLASS`):
 * it was a hand-rolled `p-4` with no `sm:` step and no bed, 4px inside every
 * card's words from `sm` up (pixel-craft class 3).
 */
describe("a departure with no crew", () => {
  it("says so on the card's own geometry", () => {
    renderCrew({ members: [] });
    const note = screen.getByText(t("manifest.noCrew"));
    const panel = note.parentElement as HTMLElement;
    expect(panel).toHaveClass(...TONE_PANEL_CLASS.split(" "), "border-warning/50", "bg-warning/10");
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("draws no warning panel once anyone is crewing", () => {
    renderCrew({ members: [crew()] });
    expect(screen.queryByText(t("manifest.noCrew"))).toBeNull();
  });
});

/**
 * Issue #1852: a set job narrows what the row says the person is doing, never
 * what rating they hold.
 */
describe("a crew row's rating beside the day's job", () => {
  it("prints the rating the job does not already say", () => {
    renderCrew({ members: [crew({ standingRatings: ["assistant_instructor"] })] });
    const row = screen.getByRole("listitem");
    expect(within(row).getAllByText("Divemaster (Assistant Instructor)").length).toBeGreaterThan(0);
  });

  it("prints exactly the job, never an empty bracket, with no rating to add", () => {
    renderCrew({ members: [crew()] });
    const row = screen.getByRole("listitem");
    expect(within(row).getAllByText("Divemaster").length).toBeGreaterThan(0);
    expect(row.textContent).not.toContain("()");
  });
});

describe("danger ink on the crew's paper", () => {
  it("is absent with nothing recorded, and marks a crew member recorded not back", () => {
    const { container, unmount } = renderCrew({ members: [crew()] });
    expect(dangerToned(container)).toHaveLength(0);
    unmount();
    renderCrew({ members: [crew({ rollCall: notBackAt() })] });
    expect(dangerToned(document.body).length).toBeGreaterThan(0);
    expect(screen.getByRole("listitem")).toHaveAttribute("data-print-critical");
  });
});

describe("the crew list's hairlines", () => {
  /**
   * **The rule between two crew rows is the rule colour, never the row's tone**
   * (pixel-craft class 12, K-165). The list drew its rules with `divide-y
   * divide-border`, which colours each `<li>`'s own border — and every row's
   * tone (`ROLL_CALL_ROW_TONE`) sets that border's colour for its 4px stripe,
   * and won. An untouched crew rule read `border-strong` where the diver rules
   * read `border`, and a boarded or missing crew member's would turn green or
   * red. The rule is drawn inside the row now, off the diver list's helper.
   */
  it("draws each rule inside its row, in the rule color, from the second row down", () => {
    const { container } = renderCrew({
      members: [
        crew(),
        crew({
          id: "00000000-0000-4000-8000-0000000000c2",
          fullName: "Sal Moretti",
          rollCall: notBackAt(),
        }),
      ],
    });
    const rows = [...container.querySelectorAll<HTMLElement>("li[id^='crew-row-']")];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.parentElement?.className).not.toMatch(/(^|\s)divide-/);
    const rule = (row: HTMLElement | undefined) => row?.firstElementChild?.className ?? "";
    expect(rule(rows[0])).toContain("border-t-0");
    expect(rule(rows[1])).toMatch(/(^|\s)border-t(\s|$)/);
    expect(rule(rows[1])).toContain("border-border");
    // The tone keeps its colour on the row's own box, whose one border is the
    // stripe.
    expect(rows[1]?.className).toContain("border-danger");
  });
});

describe("a crew member rostered on another boat", () => {
  const clash = (title: string) => [{ tripId: "00000000-0000-4000-8000-0000000000aa", title }];
  const keiko = crew({ clashes: clash("Wreck run") });
  const sal = crew({
    id: "00000000-0000-4000-8000-0000000000c2",
    fullName: "Sal Moretti",
    roles: ["captain"],
    clashes: clash("Night dive"),
  });

  it("names the other boat at the dock, until somebody has tapped them", () => {
    const counted = {
      ...sal,
      rollCall: {
        state: "boarded",
        occurredAt: new Date("2026-09-11T11:00:00.000Z"),
        recordedByName: "Keiko Tanaka",
      } as RollCallRecord,
    };
    for (const draw of [
      (members: TripManifest["crew"]) => renderCrew({ members, checkpoint: "departure" }),
      (members: TripManifest["crew"]) =>
        renderOnDeck({ divers: [], crew: members, checkpoint: "departure" }),
    ]) {
      const { container, unmount } = draw([keiko, counted]);
      expect(container).toHaveTextContent("Also scheduled on Wreck run at these hours.");
      expect(container).not.toHaveTextContent("Night dive");
      unmount();
    }
  });

  it("says nothing about another boat after a dive, where it would read as an excuse", () => {
    renderCrew({ members: [keiko, sal], checkpoint: "after_dive_1" });
    renderOnDeck({ divers: [], crew: [keiko, sal], checkpoint: "after_dive_1" });
    expect(screen.queryByText(/scheduled on/)).toBeNull();
  });
});

/**
 * Domain review 2026-10-16: a crew member marked not back aboard is a missing
 * person too, and their report starts from their own panel, as a diver's does.
 */
describe("a crew member's missing diver report starts from their own sheet", () => {
  const start = () => screen.queryByRole("button", { name: /Start a missing diver report/ });
  const draw = (member: TripManifest["crew"][number], mayStart = true) =>
    renderOnDeck({
      divers: [],
      crew: [member],
      missingDiver: { startMissingDiverReport: mayStart ? vi.fn(async () => null) : null },
    });

  it("offers it, named for the crew member, once they are marked not back aboard", () => {
    draw(crew({ rollCall: notBackAt() }));
    expect(start()).toHaveAccessibleName(`${t("incidents.missingDiver.start")} — Keiko Tanaka`);
  });

  it("offers nothing to a reader who may not start a report, or about someone not missing", () => {
    draw(crew({ rollCall: notBackAt() }), false);
    expect(start()).toBeNull();
    cleanup();
    draw(crew());
    expect(start()).toBeNull();
  });
});
