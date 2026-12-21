import { describe, expect, it } from "vitest";
import type { DaySpine, TodayAction } from "@/features/day/today";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";
import { aDayStation, aTodayAction } from "@/test/day-spine";
import { agencyCheckCardsAhead } from "./TodayAgencyCheck";

const now = new Date("2026-12-04T08:00:00Z");

function card(id: string, firstName: string): AgencyCheckableCard {
  return {
    certificationId: id,
    personId: `p-${id}`,
    fullName: `${firstName} Ortiz`,
    agency: "naui",
    query: {
      agency: "naui",
      firstName,
      lastName: "Ortiz",
      birthDate: "1990-04-12",
      cardNumber: null,
    },
  };
}

const lena = card("a", "Lena");
const mara = card("b", "Mara");
const ivo = card("c", "Ivo");
const teo = card("d", "Teo");

function row(at: string, pending: AgencyCheckableCard): TodayAction {
  return aTodayAction({
    id: `blocker:${pending.personId}-${at}:certification_pending`,
    kind: "certification",
    subject: pending.fullName,
    detail: "Certification not verified yet",
    actionLabel: "Verify certification",
    href: `/shop/reef-divers/divers/${pending.personId}`,
    dueAt: new Date(at),
    agencyCheck: { personId: pending.personId, cards: [pending] },
  });
}

/** extension-certs-18: Today's "Check all" reaches the next three days' pending cards, each once. */
describe("agencyCheckCardsAhead", () => {
  it("gathers the next three days' cards, earliest first, each once, and nothing later", () => {
    const spine: DaySpine = {
      stations: [aDayStation({ rows: [row("2026-12-04T14:00:00Z", mara)] })],
      desk: [row("2026-12-04T09:00:00Z", lena), row("2026-12-04T10:00:00Z", mara)],
      tomorrow: {
        stations: [aDayStation({ rows: [row("2026-12-05T09:00:00Z", ivo)] })],
        jobs: 1,
      },
      week: { jobs: 1, rows: [row("2026-12-09T09:00:00Z", teo)] },
      handledHelp: [],
    };
    expect(agencyCheckCardsAhead(spine, now).map((each) => each.certificationId)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});
