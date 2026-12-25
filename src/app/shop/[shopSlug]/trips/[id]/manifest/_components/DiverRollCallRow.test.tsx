// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import { instance } from "@/test/narrow";
import { renderOnDeck } from "@/test/render-on-deck";
import { DiverRollCallRow } from "./DiverRollCallRow";
import {
  boardedAt,
  dangerToned,
  diver,
  diverContext,
  notBackAt,
  renderList,
  t,
} from "./diver-roll-call.test-support";

const staff = staffTranslator("en-US");

afterEach(cleanup);

describe("a blocked diver at the dock", () => {
  it("wears the blocked tone even when recorded aboard, and prints in ink", () => {
    const { container } = renderList({
      checkpoint: "departure",
      divers: [
        diver({
          readiness: { status: "blocked", blockers: [{ code: "certification_missing" }] },
          rollCall: boardedAt(),
        }),
      ],
    });
    const row = instance(container.querySelector("li[id^='diver-row-']"), HTMLElement);
    expect(row.className).toContain("border-danger");
    expect(row.className).not.toContain("bg-success-tint");
    expect(row).toHaveAttribute("data-print-critical");
  });
});

/**
 * **A diver first counted aboard after a dive is boarding then**: they joined at the second site,
 * so the row says what the
 * dock would have said about their readiness. The tap stays — after a dive the
 * roll call is a head count readiness never gates — but the crew decide with
 * the blocker in view.
 */
describe("a diver with no earlier boarding, after a dive", () => {
  const blocked: TripManifest["divers"][number]["readiness"] = {
    status: "blocked",
    blockers: [{ code: "certification_missing" }],
  };

  it("shows the dock's readiness warning and the way to clear it", () => {
    const { container } = renderOnDeck({
      divers: [diver({ readiness: blocked, boardedEarlier: false })],
    });
    expect(dangerToned(container).length).toBeGreaterThan(0);
    expect(container).toHaveTextContent(t("manifest.resolveBlockersLink"));
  });

  it("puts nothing beside a diver recorded not back aboard but the alarm", () => {
    const { container } = renderOnDeck({
      divers: [
        diver({
          readiness: blocked,
          boardedEarlier: false,
          birthday: { status: "today" },
          rollCall: notBackAt(),
        }),
      ],
    });
    const flags = container.querySelector("[data-deck-flags]");
    expect(flags).not.toHaveTextContent("Blocked");
    expect(flags).not.toHaveTextContent("Birthday");
  });

  it("keeps the split buddy team's alert beside a diver recorded not back aboard", () => {
    const { container } = renderOnDeck({
      divers: [
        diver({
          boardedEarlier: true,
          buddyAlert: "separated_after_dive",
          buddyTeam: { teamId: "t-1", others: [] },
          rollCall: notBackAt(),
        }),
      ],
    });
    expect(container.querySelector("[data-deck-flags]")).toHaveTextContent(
      staff("shared.buddyTeam.separatedAfterDive"),
    );
  });

  it("stays quiet for a diver counted aboard earlier", () => {
    const { container } = renderOnDeck({
      divers: [diver({ readiness: blocked, boardedEarlier: true })],
    });
    expect(dangerToned(container)).toHaveLength(0);
  });
});

describe("DiverRollCallRow, drawn on its own", () => {
  it("is one list item carrying the diver's row id", () => {
    const missing = diver({ rollCall: notBackAt() });
    const { container } = render(
      <ul>
        <DiverRollCallRow context={diverContext({ divers: [missing] })} diver={missing} index={0} />
      </ul>,
    );
    const row = instance(container.querySelector("li"), HTMLElement);
    expect(row.id).toBe(`diver-row-${missing.bookingId}`);
  });
});

describe("a diver's age on the live Deck", () => {
  it("is said once, in words under the name", () => {
    const { container } = renderOnDeck({ divers: [diver({ age: 27, minor: false })] });
    expect(container.querySelector("[data-deck-flags]")).toHaveTextContent("Diver · age 27");
    expect(container.textContent?.match(/age 27/gi)).toHaveLength(1);
  });

  it("keeps the minor flag for a minor whose row lost the capsule to a block", () => {
    renderOnDeck({
      checkpoint: "departure",
      divers: [
        diver({
          age: 12,
          minor: true,
          readiness: { status: "blocked", blockers: [{ code: "certification_missing" }] },
        }),
      ],
    });
    expect(screen.getByText("Minor · age 12")).toBeVisible();
  });
});
