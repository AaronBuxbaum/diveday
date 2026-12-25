// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import type { RiderMedicalHold } from "@/lib/waivers/medical-mark";
import { instance } from "@/test/narrow";
import { renderOnDeck } from "@/test/render-on-deck";
import { DiverRollCall } from "./DiverRollCall";
import { DiverRowTrigger } from "./DiverRowTrigger";
import {
  boardedAt,
  dangerToned,
  diver,
  diverContext,
  renderList,
  type TestLocale,
  t,
} from "./diver-roll-call.test-support";

const staff = staffTranslator("en-US");

afterEach(cleanup);

/**
 * **A rider boarding under a medical hold, riding only** (H-20261009-rider-snorkeler-medical). The hold is
 * never a blocker, so the row's capsule says it: below a desk blocker and a
 * team that did not come back after a dive, above the minor, depth and
 * birthday capsules, and at every checkpoint, since a rider back aboard after
 * a dive is still not to go in the water.
 */
describe("the rider's riding-only capsule", () => {
  const NOT_CLEARED = "Riding only: MD said no";
  const REFERRAL = "Riding only: referred";
  const notCleared: RiderMedicalHold = {
    kind: "not_cleared",
    at: new Date("2026-08-20T12:00:00.000Z"),
    evaluatedOn: "2026-08-19",
  };
  const referral: RiderMedicalHold = {
    kind: "referral",
    at: new Date("2026-08-20T12:00:00.000Z"),
  };
  const rider = (overrides: Partial<TripManifest["divers"][number]> = {}) =>
    diver({
      participantType: "rider",
      medicalWaiver: null,
      riderMedicalHold: notCleared,
      ...overrides,
    });

  function capsuleOf(container: HTMLElement) {
    return container.querySelector("[data-person-row-flags]");
  }

  it("says an open referral on the row, and in the dated sentence the details and paper both carry", () => {
    const { container } = renderList({ divers: [rider({ riderMedicalHold: referral })] });
    expect(capsuleOf(container)).toHaveTextContent(REFERRAL);
    const sentence =
      /Referred to a physician on Aug\s20,\s2026 with no answer on file: riding only, not in the water/;
    const paper = render(
      <DiverRollCall context={diverContext({ divers: [rider({ riderMedicalHold: referral })] })} />,
    );
    expect(paper.container).toHaveTextContent(sentence);
    paper.unmount();
    cleanup();
    const deck = renderOnDeck({ divers: [rider({ riderMedicalHold: referral })] });
    expect(deck.container).toHaveTextContent(sentence);
  });

  it("yields to Blocked at the dock", () => {
    const { container } = renderList({
      checkpoint: "departure",
      divers: [
        rider({
          readiness: { status: "blocked", blockers: [{ code: "certification_missing" }] },
        }),
      ],
    });
    expect(capsuleOf(container)).toHaveTextContent("Blocked");
    expect(capsuleOf(container)).not.toHaveTextContent(NOT_CLEARED);
  });

  it("yields to a team that did not come back after a dive", () => {
    const { container } = renderList({
      divers: [
        rider({
          buddyAlert: "separated_after_dive",
          buddyTeam: { teamId: "t-1", others: [] },
        }),
      ],
    });
    expect(capsuleOf(container)).toHaveTextContent(staff("shared.buddyTeam.separatedAfterDive"));
    expect(capsuleOf(container)).not.toHaveTextContent(NOT_CLEARED);
  });

  it("outranks the minor, depth and birthday capsules", () => {
    const { container } = renderList({
      divers: [
        rider({
          age: 13,
          minor: true,
          advisories: [
            {
              code: "depth_exceeds_ceiling",
              params: {
                limitDepth: 18,
                siteDepth: 30,
                unit: "meters",
                basis: "certification",
                level: "open_water",
              },
            },
          ],
          birthday: { status: "today" },
        }),
      ],
    });
    expect(capsuleOf(container)).toHaveTextContent(NOT_CLEARED);
    expect(capsuleOf(container)).not.toHaveTextContent("Minor");
  });

  it("stays on the row after a dive, for a rider counted aboard", () => {
    for (const checkpoint of ["after_dive_1", "after_dive_2"] as const) {
      const { container, unmount } = renderList({
        checkpoint,
        divers: [rider({ boardedEarlier: true, rollCall: boardedAt() })],
      });
      expect(capsuleOf(container), checkpoint).toHaveTextContent(NOT_CLEARED);
      unmount();
    }
  });
});

describe("the exception's line", () => {
  it.each([
    ["a birthday", diver({ birthday: { status: "today" } }), "Birthday today"],
    ["a seat the desk wrote off", diver({ notHere: true }), "Not here"],
  ] as const)("carries %s beside the name, never inside its column", (_label, row, text) => {
    const { container } = renderList({ divers: [row] });
    expect(container.querySelector("[data-person-row-flags]")).toHaveTextContent(text);
    expect(container.querySelector("[data-person-row-name]")).not.toHaveTextContent(text);
  });

  it("draws nothing for a row with no exception", () => {
    const { container } = renderList({ divers: [diver()] });
    expect(container.querySelector("[data-person-row-flags]")).toBeNull();
  });
});

/**
 * The welcome word (ADR 20260904-reef-all-the-way-down slice 16d). D22's boundary is that a cue
 * invites a human welcome and is never a profile badge, so what these assert is
 * the difference: muted text under the name, at manifest size, outside the
 * row's one-capsule chain.
 */
describe("the welcome word", () => {
  /** The element carrying the cue's words, wherever it sits in the row. */
  function welcomeLine(container: HTMLElement, text: string) {
    return [...container.querySelectorAll<HTMLElement>("span")].find(
      (element) => element.textContent === text,
    );
  }

  it("says nothing about a diver who consented to nothing", () => {
    const { container } = renderList({ divers: [diver()] });
    expect(container.textContent).not.toContain("First dive with us");
  });

  it("renders as muted text under the name, at 16px", () => {
    const { container } = renderList({
      divers: [diver({ welcomeCue: { kind: "first_trip" } })],
    });
    const line = welcomeLine(container, "First dive with us");
    expect(line).toBeDefined();
    // `text-base`, not the 12.5px the canvas drew: this is a safety surface,
    // where the licence to trade legibility for restraint stops.
    expect(line?.className).toContain("text-base");
    expect(line?.className).toContain("text-muted");
  });

  it("is never a badge", () => {
    const { container } = renderList({
      divers: [diver({ welcomeCue: { kind: "returning", years: 3 } })],
    });
    const line = welcomeLine(container, "Back after 3 years");
    expect(line).toBeDefined();
    // A `Badge` is a pill: rounded-full, a tint fill, a border. None of those.
    expect(line?.className).not.toMatch(/rounded-full|bg-\w+-tint|border/);
  });

  it("leaves the row's one capsule to the exception that earned it", () => {
    // A diver with both a cue and a birthday shows the birthday capsule *and*
    // the cue as text — the cue does not enter the priority chain at all.
    const { container } = renderList({
      divers: [
        diver({
          welcomeCue: { kind: "first_trip" },
          birthday: { status: "today" },
        }),
      ],
    });
    expect(welcomeLine(container, "First dive with us")).toBeDefined();
    expect(container.textContent).toContain("Birthday today");
  });
});

/**
 * **A released seat and a diver still walking down the dock are not the same
 * row** (`dive-domain-expert` review 20260911).
 *
 * The manifest keeps every non-cancelled booking on purpose, so the counter's
 * write-off stays on the list — and until this chip the only booking signal it
 * carried was "Checked in", which made a settled seat read as somebody merely
 * late. On the row rather than in the person sheet, because the sheet costs a
 * tap and the point is to stop the crew looking.
 */
describe("the counter's write-off is on the row", () => {
  const NOT_HERE: Record<TestLocale, string> = { "en-US": "Not here", "es-ES": "No vino" };

  it.each(["en-US", "es-ES"] as const)(
    "shows it without opening the sheet, in %s",
    (locale: TestLocale) => {
      const { container } = renderOnDeck({
        locale,
        checkpoint: "departure",
        divers: [diver({ notHere: true, checkedIn: true })],
      });
      const flags = instance(
        container.querySelector<HTMLElement>("[data-deck-flags]"),
        HTMLElement,
      );
      expect(within(flags).getByText(NOT_HERE[locale])).toBeVisible();
      // Quiet, not an alarm: it is why a crew member should stop looking.
      expect(dangerToned(flags)).toEqual([]);
    },
  );

  it("says nothing about a diver nobody wrote off", () => {
    renderList({ checkpoint: "departure", divers: [diver({ checkedIn: true })] });
    expect(screen.queryByText(NOT_HERE["en-US"])).toBeNull();
  });
});

describe("DiverRowTrigger, drawn on its own", () => {
  const at = { lateAt: null, locale: "en-US", timezone: "America/New_York" };

  it("numbers the row from one and holds no capsule line when there is nothing to say", () => {
    const { container } = render(
      <DiverRowTrigger diver={diver()} index={4} capsule={null} typeBadge={null} {...at} t={t} />,
    );
    expect(container.textContent).toMatch(/^05Meera Iyer/);
    expect(container.querySelector("[data-person-row-flags]")).toBeNull();
  });

  it("says the diver's running-late word under the name", () => {
    const { container } = render(
      <DiverRowTrigger
        diver={diver()}
        index={0}
        capsule={<span>Blocked</span>}
        typeBadge={null}
        {...at}
        lateAt={new Date("2026-09-11T11:42:00.000Z")}
        t={t}
      />,
    );
    expect(container.textContent?.replace(/\s/g, " ")).toContain("Running late, said 7:42 AM");
  });
});

/**
 * **"Checked in at the desk" on the row**: the two
 * the desk checked in read apart from the eight still to come without a tap
 * on each name, in the welcome word's quiet clothes.
 */
describe("the desk's check-in is on the dock row", () => {
  const CHECKED_IN: Record<TestLocale, string> = {
    "en-US": "Checked in at the desk",
    "es-ES": "Ya se registró en el mostrador",
  };

  it.each(["en-US", "es-ES"] as const)(
    "shows it under the name without opening the sheet, in %s",
    (locale: TestLocale) => {
      const { container } = renderOnDeck({
        locale,
        checkpoint: "departure",
        divers: [diver({ checkedIn: true })],
      });
      const flags = instance(
        container.querySelector<HTMLElement>("[data-deck-flags]"),
        HTMLElement,
      );
      const line = within(flags).getByText(CHECKED_IN[locale]);
      expect(line.className).toContain("text-muted");
      expect(line.className).not.toMatch(/rounded-full|bg-\w+-tint|border/);
    },
  );

  it("says nothing for a diver still to come, or once the crew has boarded them", () => {
    renderList({
      checkpoint: "departure",
      divers: [diver(), diver({ bookingId: "b-2", checkedIn: true, rollCall: boardedAt() })],
    });
    expect(screen.queryByText(CHECKED_IN["en-US"])).toBeNull();
  });
});
