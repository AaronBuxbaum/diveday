import { describe, expect, it } from "vitest";
import type { DaySpine, TodayAction } from "@/features/day/today";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";
import { aDayStation, aTodayAction } from "@/test/day-spine";
import { agencyCheckCardsAhead } from "./TodayAgencyCheck";

const now = new Date("2026-12-04T08:00:00Z");

function card(id: string): AgencyCheckableCard {
  return {
    certificationId: id,
    personId: `p-${id}`,
    fullName: "Lena Ortiz",
    agency: "naui",
    query: {
      agency: "naui",
      firstName: "Lena",
      lastName: "Ortiz",
      birthDate: "1990-04-12",
      cardNumber: null,
    },
  };
}

function row(at: string, ...cards: AgencyCheckableCard[]): TodayAction {
  return aTodayAction({
    dueAt: new Date(at),
    agencyCheck: { personId: cards[0]?.personId ?? "p", cards },
  });
}

/** extension-certs-18: Today's "Check all" reaches the next three days' pending cards, each once. */
describe("agencyCheckCardsAhead", () => {
  it("gathers the next three days' cards, earliest first, each once, and nothing later", () => {
    const spine: DaySpine = {
      stations: [aDayStation({ rows: [row("2026-12-04T14:00:00Z", card("b"))] })],
      desk: [row("2026-12-04T09:00:00Z", card("a"), card("b"))],
      tomorrow: {
        stations: [aDayStation({ rows: [row("2026-12-05T09:00:00Z", card("c"))] })],
        jobs: 1,
      },
      week: { jobs: 1, rows: [row("2026-12-09T09:00:00Z", card("d"))] },
      handledHelp: [],
    };
    expect(agencyCheckCardsAhead(spine, now).map((each) => each.certificationId)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});
